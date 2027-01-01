import AppKit
import Foundation
import Network
import os
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@MainActor private func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }

@MainActor private func until(_ done: @MainActor () async throws -> Bool) async throws {
  for _ in 0..<400 {
    if try await done() { return }
    try await Task.sleep(for: .milliseconds(20))
  }
}

private let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")

@MainActor private func chat(_ status: ChatStatus = .idle) -> Chat {
  Chat(id: "a", projectID: "trail", title: "Chat a", status: status, updatedAt: .now)
}

@Suite(.serialized, .timeLimit(.minutes(1))) @MainActor struct GuiRound24Tests {
  @Test(.enabled(if: ComputerServer.node != nil)) func aTerminalThatOpensBeforeTheChatListWaitsForItsFolder() async throws {
    let fake = try await ComputerServer("home", "Home")
    defer { fake.stop() }
    let server = try fake.client()
    let w = Workspace(server, Preferences(), Tabs(), live: false)
    let chat = Chat(id: "chat-1", projectID: "trail", title: "One", status: .idle, updatedAt: .now)
    var shell = ShellState(projects: [Project(id: "trail", name: "trail-map", path: "/sample/other")], chats: [chat])
    shell.stale = true
    w.update(shell)
    let pane = Pane.terminal("chat-1", "term-1")
    let ref = try #require(pane.terminalRef)
    w.tabs = Tabs()
    w.tabs.insert(.pane(pane))
    w.openingTerminals.insert(ref)
    await w.openMounted(ref, chat: "chat-1", folder: shell.projects[0])
    #expect(w.tabs.terminalLaunchFailures[pane] == nil)
    let opened = try await fake.requests("terminal.open")
    #expect(opened.count == 1 && opened.first?["cwd"] as? String == "/sample/trail-map")
  }

  @Test func aShellThatDidNotStartGetsANewTryAfterARestart() throws {
    var tabs = Tabs()
    let shell = Pane.terminal("a", "term-1"), agent = Pane.terminal("a", TerminalRef(chatID: "a", agent: .codex).terminalID)
    for pane in [shell, agent] {
      tabs.terminalLaunchFailures[pane] = .init(message: "Folder unavailable.", directory: "/sample", worktree: nil, model: nil)
    }
    let back = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(tabs))
    #expect(Array(back.terminalLaunchFailures.keys) == [agent])
  }

  @Test func textThatScrollsUnderTheTitleFades() {
    let transcript = Transcript(Style(Preferences()))
    transcript.frame = NSRect(x: 0, y: 0, width: 600, height: 180)
    transcript.accept(.snapshot((0..<30).map { ChatMessage(id: "\($0)", role: .assistant, text: "Line \($0)", createdAt: .now) }))
    transcript.layoutSubtreeIfNeeded()
    for (top, hidden) in [(CGFloat(0), true), (90, false)] {
      transcript.contentView.scroll(to: NSPoint(x: 0, y: top))
      transcript.reflectScrolledClipView(transcript.contentView)
      transcript.needsLayout = true
      transcript.layoutSubtreeIfNeeded()
      #expect(transcript.topFade.isHidden == hidden)
    }
    #expect(transcript.topFade.frame.minY == 0 && transcript.topFade.frame.height == Measures.topFade)
  }

  @Test func gitToolsThatAreNotHereStayInOneClosedGroup() async throws {
    let fixture = try SourceSettingsFixture()
    let w = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    w.update(fixture.shell)
    w.connected = true
    w.permissions = ["settings:write"]
    let settings = Settings(w)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    func words() -> [String] { all(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
    settings.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.scrollOffset(for: "More services") != nil && rows.scrollOffset(for: "GitLab") == nil)
    let host = try #require(settings.projectTargets.first?.id)
    settings.toggleSourceDisclosure(host + ":more-services", rows: rows)
    settings.layoutSubtreeIfNeeded()
    let open = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(open.scrollOffset(for: "GitLab") != nil && open.scrollOffset(for: "Jujutsu") == nil)
    for word in words() {
      #expect(!word.contains("`") && !word.contains("on this server") && !word.contains("authenticated") && !word.contains("Coming Soon"), "\(word)")
    }
  }

  @Test func aNarrowRowShortensTheVersionAndNotTheState() async throws {
    NativeStrings.choice = "de"
    defer { NativeStrings.choice = nil }
    let fixture = try SourceSettingsFixture()
    let w = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    w.update(fixture.shell)
    w.connected = true
    w.permissions = ["settings:write"]
    let settings = Settings(w)
    settings.frame.size = NSSize(width: 700, height: 900)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    settings.layoutSubtreeIfNeeded()
    let labels = all(settings).compactMap { $0 as? NSTextField }
    let states = labels.filter { $0.stringValue == "Nicht angemeldet" }
    #expect(!states.isEmpty)
    for state in states { #expect(state.frame.width >= state.intrinsicContentSize.width) }
    let version = try #require(labels.first { $0.stringValue.hasPrefix("gh version") })
    #expect(version.frame.width > 0 && version.frame.width < version.intrinsicContentSize.width)
  }

  @Test func theQuitQuestionSaysItsMemoryOnce() throws {
    let dialog = quitDialog(Style(Preferences())) { _, _ in }
    let content = try #require(dialog.panel.contentView)
    let words = all(content).compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: "\n")
    #expect(!words.contains("remembers") && words.contains("You can change this in Settings, General."))
  }

  private func application() -> Application {
    let app = Application(server: FixtureServer(sample: true), live: false)
    app.workspace.connected = true
    app.workspace.update(.init(projects: [trail], chats: [chat()]))
    app.main.setContentSize(NSSize(width: 1180, height: 700))
    return app
  }

  @Test func aTabWithSeveralPanesKeepsTheWidthOfItsWindow() throws {
    let app = application()
    let w = app.workspace
    w.tabs = Tabs()
    let panes: [Pane] = [.chat("a"), .browser(UUID()), .terminal("a", "term-1")]
    let many = w.tabs.insert(.split(UUID(), false, 0.5, .pane(panes[0]), .split(UUID(), false, 0.5, .pane(panes[1]), .pane(panes[2]))))
    w.displayTab()
    app.detach(many, nil)
    let child = try #require(app.children.first)
    defer { child.main.close(); app.main.close() }
    #expect(child.main.contentRect(forFrameRect: child.main.frame).width == 1180)
    child.workspace.layoutSubtreeIfNeeded()
    #expect(panes.allSatisfy { child.workspace.panes[$0]?.isHidden == false })
  }

  @Test func theFileMenuOpensAWindowWithANewChat() throws {
    let app = application()
    let command = try #require(app.catalog().first { $0.title == "New Window" })
    #expect(MenuEntry.bar[0].entries.contains { if case .command(let title) = $0 { title == "New Window" } else { false } })
    command.run()
    let child = try #require(app.children.first)
    defer { child.main.close(); app.main.close() }
    #expect(child.workspace.focused?.draft.newChat != nil && child.workspace.tabs.ids.count == 1)
    #expect(app.snapshot().windows?.count == 1)
  }

  #if !FOX_STORE
    private func browser(_ tabs: Tabs = Tabs()) throws -> (Workspace, NSWindow, Pane, Browser) {
      let w = Workspace(FixtureServer(), Preferences(), tabs, live: false)
      w.setFrameSize(NSSize(width: 1200, height: 760))
      let window = LookFixture.Window(contentRect: w.frame, styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = w
      w.update(.init(projects: [trail], chats: [chat()]))
      if tabs.ids.isEmpty { w.open("a") } else { w.displayTab() }
      let view = try #require(w.showBrowser())
      w.layoutSubtreeIfNeeded()
      view.isSeen = { _ in true }
      let pane = try #require(w.leaves.first { $0.isBrowser })
      return (w, window, pane, view)
    }

    @Test func aBrowserPaneComesBackWithItsPageAndLoadsWhenTheServerIsBack() async throws {
      let first = try await PageServer(), port = first.port
      let address = "http://localhost:\(port)/"
      let (w, window, pane, view) = try browser()
      view.address.stringValue = address
      view.loadPage()
      try await until { first.count == 1 && view.page?.isLoading == false }
      let saved = try JSONDecoder().decode(SavedWorkspace.self, from: JSONEncoder().encode(SavedWorkspace(w)))
      #expect(saved.tabs.pageAddresses[pane] == address)
      window.close()
      first.stop()
      try await Task.sleep(for: .milliseconds(200))

      let (_, next, _, back) = try browser(saved.tabs)
      defer { next.close() }
      #expect(back.address.stringValue == address)
      try await until { !back.tryAgain.isHidden }
      #expect(back.empty.stringValue == "The server at localhost:\(port) is off" && !back.tryAgain.isHidden)
      let second = try await PageServer(port: port)
      defer { second.stop() }
      try await until { back.page?.isHidden == false && back.page?.isLoading == false && second.count > 0 }
      #expect(back.page?.isHidden == false && back.tryAgain.isHidden)
    }

    @Test func aLocalPageLoadsAgainAfterTheTurnButNotUnderTyping() async throws {
      let server = try await PageServer()
      defer { server.stop() }
      let (w, window, _, view) = try browser()
      defer { window.close() }
      view.address.stringValue = "http://localhost:\(server.port)/"
      view.loadPage()
      try await until { server.count == 1 && view.page?.isLoading == false }
      let page = try #require(view.page)
      _ = try await page.evaluateJavaScript("window.scrollTo(0, 600); 1")
      func turn() {
        w.update(.init(projects: [trail], chats: [chat(.working)]))
        w.update(.init(projects: [trail], chats: [chat(.done)]))
      }
      turn()
      try await until { server.count == 2 && !page.isLoading && view.keptPlace == nil }
      #expect(server.count == 2)
      try await until { try await page.evaluateJavaScript("window.scrollY") as? Double == 600 }
      #expect(try await page.evaluateJavaScript("window.scrollY") as? Double == 600)

      _ = try await page.evaluateJavaScript("document.querySelector('textarea').focus(); 1")
      view.reloadAfterTurn(every: .milliseconds(30))
      try await Task.sleep(for: .milliseconds(400))
      #expect(server.count == 2)
      _ = try await page.evaluateJavaScript("document.activeElement.blur(); 1")
      try await until { server.count == 3 }
      #expect(server.count == 3)
    }
  #endif
}

/// A page on a port of this computer that counts how often it was asked for.
private final class PageServer: Sendable {
  private let listener: NWListener
  private let asked = OSAllocatedUnfairLock(initialState: 0)
  var port: UInt16 { listener.port?.rawValue ?? 0 }
  var count: Int { asked.withLock { $0 } }

  init(port: UInt16 = 0) async throws {
    let options = NWParameters.tcp
    options.allowLocalEndpointReuse = true
    listener = try NWListener(using: options, on: NWEndpoint.Port(rawValue: port) ?? .any)
    let asked = asked
    listener.newConnectionHandler = { connection in
      connection.start(queue: .global())
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
        guard let data, let text = String(data: data, encoding: .utf8) else { return connection.cancel() }
        if text.hasPrefix("GET / ") { asked.withLock { $0 += 1 } }
        let body = "<!doctype html><body style='height:3000px'><textarea></textarea></body>"
        let answer = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
        connection.send(content: Data(answer.utf8), completion: .contentProcessed { _ in connection.cancel() })
      }
    }
    let (states, feed) = AsyncStream<Void>.makeStream()
    listener.stateUpdateHandler = { if case .ready = $0 { feed.yield() } }
    listener.start(queue: .global())
    for await _ in states { break }
  }

  func stop() { listener.cancel() }
}

@MainActor @Test func theEmptyBrowserSpeaksTheLanguageOfFox() {
  let before = NativeStrings.choice
  NativeStrings.choice = "de"
  defer { NativeStrings.choice = before }
  let browser = Browser(Style(Preferences()))
  #expect(browser.empty.stringValue != "Enter a web address to begin")
  #expect(browser.reload.accessibilityLabel() == "Neu laden" && browser.go.accessibilityLabel() == "Seite öffnen")
}
