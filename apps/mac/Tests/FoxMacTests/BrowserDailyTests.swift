import AppKit
import Network
import Testing
import WebKit
import os

@testable import FoxKit
@testable import FoxMac
@testable import FoxTerm

final class SiteServer: Sendable {
  private let listener: NWListener
  private let asked = OSAllocatedUnfairLock(initialState: [String]())
  private let held = OSAllocatedUnfairLock(initialState: [NWConnection]())
  var port: UInt16 { listener.port?.rawValue ?? 0 }
  var requests: [String] { asked.withLock { $0 } }
  func count(_ path: String) -> Int { requests.filter { $0.hasPrefix("GET \(path) ") }.count }
  func url(_ path: String = "/") -> URL { URL(string: "http://localhost:\(port)\(path)")! }

  init() async throws {
    listener = try NWListener(using: .tcp, on: .any)
    let asked = asked, held = held
    listener.newConnectionHandler = { connection in
      connection.start(queue: .global())
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
        guard let data, let text = String(data: data, encoding: .utf8) else { return connection.cancel() }
        asked.withLock { $0.append(text) }
        let path = text.split(separator: " ").dropFirst().first.map(String.init) ?? "/"
        if path == "/slow" { return held.withLock { $0.append(connection) } }
        var head = "Content-Type: text/html\r\n", body = "<!doctype html><title>Page \(path)</title><h1>Trail map</h1><p>Ridge path</p>"
        switch path {
        case "/ask": body = "<!doctype html><title>Ask</title><script>while (true) alert(1)</script>"
        case "/zip":
          head = "Content-Type: application/zip\r\nContent-Disposition: attachment; filename=\"trails.zip\"\r\n"
          body = "trail files"
        case "/links":
          body = """
            <!doctype html><title>Links</title><body style='margin:0'>
            <a id=blank href='/second' target=_blank rel=opener style='position:absolute;left:0;top:0;width:200px;height:40px'>Blank</a>
            <a id=plain href='/third' style='position:absolute;left:0;top:60px;width:200px;height:40px'>Plain</a>
            <input id=file type=file multiple style='position:absolute;top:120px'></body>
            """
        case "/styled": body = "<!doctype html><title>Styled</title><link rel=stylesheet href='/style.css'><p>Text</p>"
        case "/style.css":
          head = "Content-Type: text/css\r\nCache-Control: max-age=3600\r\n"
          body = "p { color: green }"
        case "/sign-in": head += "Set-Cookie: session=fox; Max-Age=86400; Path=/\r\n"
        default: break
        }
        let answer = "HTTP/1.1 200 OK\r\n\(head)Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
        connection.send(content: Data(answer.utf8), completion: .contentProcessed { _ in connection.cancel() })
      }
    }
    let (states, feed) = AsyncStream<Void>.makeStream()
    listener.stateUpdateHandler = { if case .ready = $0 { feed.yield() } }
    listener.start(queue: .global())
    for await _ in states { break }
  }

  func stop() {
    listener.cancel()
    held.withLock { $0.forEach { $0.cancel() } }
  }
}

@MainActor private func until(_ done: @MainActor () async throws -> Bool) async throws {
  for _ in 0..<300 {
    if try await done() { return }
    try await Task.sleep(for: .milliseconds(20))
  }
}

@MainActor struct BrowserStage {
  let w: Workspace, window: NSWindow, browser: Browser, pane: Pane

  init(_ preferences: Preferences = Preferences(), size: NSSize = NSSize(width: 1200, height: 760)) throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    window = LookFixture.Window(contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = w
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "one", projectID: "trail", title: "One", status: .idle, updatedAt: .now)]))
    w.open("one")
    browser = try #require(w.showBrowser())
    browser.chooseFiles = { _, _, done in done(nil) }
    browser.copyPicture = { _ in }
    pane = try #require(w.leaves.first { $0.isBrowser })
    w.layoutSubtreeIfNeeded()
  }

  func load(_ url: URL) async throws {
    browser.address.stringValue = url.absoluteString
    browser.loadPage()
    try await until { browser.page?.url == url && browser.page?.isLoading == false && browser.page?.title?.isEmpty == false }
    w.layoutSubtreeIfNeeded()
  }

  func menu(_ title: String) -> NSMenuItem? { browser.pageMenu().items.first { $0.title.hasPrefix(title) } }

  func click(_ point: NSPoint, _ flags: NSEvent.ModifierFlags = []) throws {
    let page = try #require(browser.page)
    let place = page.convert(NSPoint(x: point.x, y: page.isFlipped ? point.y : page.bounds.height - point.y), to: nil)
    for (kind, pressure) in [(NSEvent.EventType.leftMouseDown, Float(1)), (.leftMouseUp, 0)] {
      let event = try #require(NSEvent.mouseEvent(with: kind, location: place, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: pressure))
      if kind == .leftMouseDown { page.mouseDown(with: event) } else { page.mouseUp(with: event) }
    }
  }
}

@MainActor private func run(_ menu: NSMenuItem?) { (menu as? ChatMenuItem)?.invokeChatAction() }

#if !FOX_STORE
@Suite(.serialized, .timeLimit(.minutes(2))) @MainActor struct BrowserDailyTests {
  @Test func reloadIsStopWhileAPageLoads() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    let browser = stage.browser
    try await stage.load(site.url())
    browser.address.stringValue = site.url("/slow").absoluteString
    browser.loadPage()
    try await until { browser.loading }
    stage.w.layoutSubtreeIfNeeded()
    #expect(browser.reload.accessibilityLabel() == "Stop" && !browser.progress.isHidden && browser.progress.frame.width > 0)
    browser.reload.invoke()
    stage.w.layoutSubtreeIfNeeded()
    #expect(browser.reload.accessibilityLabel() == "Reload" && browser.progress.isHidden)
    browser.loadPage()
    try await until { site.count("/slow") > 0 && browser.loading }
    #expect(browser.loading && browser.reload.accessibilityLabel() == "Stop")
    browser.reload.invoke()
    try await until { browser.page?.isLoading == false }
    #expect(browser.page?.isLoading == false && browser.reload.accessibilityLabel() == "Reload")
  }

  @Test func reloadWithoutCacheAsksForEveryFileAgain() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/styled"))
    try await until { site.count("/style.css") == 1 }
    run(stage.menu("Reload Without Cache"))
    try await until { site.count("/style.css") == 2 }
    #expect(site.count("/style.css") == 2 && site.count("/styled") == 2)
    let command = stage.w.owner == nil ? nil : stage.w.commands.first { $0.title == "Reload Without Cache" }
    #expect(command == nil || command?.flags == [.command, .shift])
  }

  @Test func messagesOfAPageAreAnsweredInThePane() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url())
    let browser = stage.browser, page = try #require(browser.page)
    _ = try await page.evaluateJavaScript("setTimeout(() => { alert('Saved'); window.a = confirm('Delete the route?'); window.b = prompt('Name', 'Ridge'); window.c = prompt('Again'); window.done = true }, 0); 1")
    try await until { browser.dialog != nil }
    let first = try #require(browser.dialog)
    #expect(first.cancel == nil && first.accessibilityLabel() == "Message from localhost:\(site.port)")
    #expect(browser.bounds.contains(first.frame) && first.frame.minY >= 40)
    #expect(first.confirm.keyEquivalent.isEmpty)
    first.confirm.invoke()
    try await until { browser.dialog != nil && browser.dialog !== first }
    let second = try #require(browser.dialog)
    #expect(second.cancel != nil && second.field == nil)
    second.confirm.invoke()
    try await until { browser.dialog?.field != nil }
    let third = try #require(browser.dialog)
    #expect(third.field?.stringValue == "Ridge" && third.field?.accessibilityLabel() == "Name")
    third.field?.stringValue = "Lake"
    third.confirm.invoke()
    try await until { browser.dialog != nil && browser.dialog !== third }
    browser.dialog?.cancel?.invoke()
    try await until { try await page.evaluateJavaScript("window.done === true") as? Bool == true }
    #expect(try await page.evaluateJavaScript("[window.a, window.b, window.c].join()") as? String == "true,Lake,")
    #expect(browser.dialog == nil && browser.subviews.allSatisfy { !($0 is PageDialog) })
  }

  @Test func aMessageLeavesTheKeysInTheMessageBox() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url())
    let editor = try #require(stage.w.primary?.editor)
    stage.window.makeFirstResponder(editor)
    let holder = stage.window.firstResponder
    _ = try await stage.browser.page?.evaluateJavaScript("setTimeout(() => alert('Hello'), 0); 1")
    try await until { stage.browser.dialog != nil }
    #expect(stage.browser.dialog != nil && stage.window.firstResponder === holder)
    stage.w.closePane(stage.pane)
    #expect(stage.w.leaves == [.chat("one")])
  }

  @Test func aFileButtonAsksForFiles() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    let file = FileManager.default.temporaryDirectory.appending(path: "fox-browser-\(UUID().uuidString).txt")
    try Data("route".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    try await stage.load(site.url("/links"))
    var several: Bool?
    stage.browser.chooseFiles = { panel, window, done in
      several = panel.allowsMultipleSelection && window === stage.window
      done([file])
    }
    let page = try #require(stage.browser.page)
    _ = try await page.evaluateJavaScript("document.getElementById('file').click(); 1")
    try await until { try await page.evaluateJavaScript("document.getElementById('file').files.length") as? Int == 1 }
    #expect(several == true)
    #expect(try await page.evaluateJavaScript("document.getElementById('file').files[0].name") as? String == file.lastPathComponent)
  }

  @Test func aLinkForANewPageGetsATabAndKeepsItsOpener() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/links"))
    let w = stage.w, first = try #require(w.tabs.active)
    _ = try await stage.browser.page?.evaluateJavaScript("document.getElementById('blank').click(); 1")
    try await until { w.tabs.ids.count == 2 }
    #expect(w.tabs.ids.count == 2 && w.tabs.active != first && w.leaves.count == 1 && w.leaves.first?.isBrowser == true)
    #expect(w.tabs.ids.firstIndex(of: first) == 0)
    let child = try #require(w.focusedBrowser)
    try await until { child.page?.title == "Page /second" }
    #expect(child.page?.url == site.url("/second") && child.address.stringValue == site.url("/second").absoluteString)
    #expect(try await child.page?.evaluateJavaScript("window.opener !== null") as? Bool == true)
    #expect(child.project == "trail")
    #expect(stage.browser.page?.url == site.url("/links"))
  }

  @Test func aCommandClickOpensTheLinkBehindThePage() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/links"))
    let w = stage.w, first = try #require(w.tabs.active)
    try stage.click(NSPoint(x: 50, y: 80), .command)
    try await until { w.tabs.ids.count == 2 && site.count("/third") == 1 }
    #expect(w.tabs.ids.count == 2 && w.tabs.active == first && stage.browser.page?.url == site.url("/links"))
    try stage.click(NSPoint(x: 50, y: 80))
    try await until { stage.browser.page?.url == site.url("/third") }
    #expect(w.tabs.ids.count == 2 && stage.browser.page?.url == site.url("/third"))
  }

  @Test func aSignInWindowKeepsItsPageAndCloses() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/links"))
    let page = try #require(stage.browser.page)
    #expect(try await page.evaluateJavaScript("window.open('ftp://example.com/', 'n', 'width=300,height=300') === null") as? Bool == true)
    #expect(stage.w.pagePopups.isEmpty)
    _ = try await page.evaluateJavaScript("window.box = window.open('/second', 'sign', 'width=420,height=500'); 1")
    try await until { stage.w.pagePopups.count == 1 }
    let window = try #require(stage.w.pagePopups.first), child = try #require(window.contentView as? Browser)
    try await until { child.page?.title == "Page /second" }
    #expect(stage.w.tabs.ids.count == 1 && child.isPopup && child.more.isHidden && !window.isVisible)
    try await until { window.title == "Page /second" }
    #expect(window.title == "Page /second")
    _ = try await child.page?.evaluateJavaScript("window.opener.signed = true; 1")
    #expect(try await page.evaluateJavaScript("window.signed") as? Bool == true)
    var closed = false
    child.closed = { closed = true }
    _ = try await page.evaluateJavaScript("window.box.close(); 1")
    try await until { closed }
    #expect(closed)
  }

  @Test func websiteDataIsKeptForFoxOnlyAndCanBeCleared() async throws {
    let before = BrowserData.id
    #expect(before == nil && !BrowserData.store(keeps: true).isPersistent)
    let id = UUID()
    BrowserData.id = id
    defer { BrowserData.id = before }
    #expect(!BrowserData.store(keeps: false).isPersistent)
    #expect(BrowserData.store(keeps: true).isPersistent && BrowserData.store(keeps: true).identifier == id)
    let live = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: true)
    #expect((live.makePane(.browser(UUID())).content as? Browser)?.keepsData == true)

    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    #expect(!stage.browser.keepsData)
    stage.browser.keepsData = true
    try await stage.load(site.url("/sign-in"))
    let store = try #require(stage.browser.page?.configuration.websiteDataStore)
    #expect(store.identifier == id)
    try await until { await store.httpCookieStore.allCookies().count == 1 }
    run(stage.menu("Clear Website Data"))
    let question = try #require(stage.browser.dialog)
    question.cancel?.invoke()
    #expect(await store.httpCookieStore.allCookies().map(\.value) == ["fox"])
    try await stage.load(site.url())
    #expect(site.requests.last { $0.hasPrefix("GET / ") }?.contains("session=fox") == true)
    run(stage.menu("Clear Website Data"))
    stage.browser.dialog?.confirm.invoke()
    await stage.browser.clearing?.value
    #expect(await store.httpCookieStore.allCookies().isEmpty)
    try await until { site.count("/") == 2 }
    #expect(site.requests.last { $0.hasPrefix("GET / ") }?.contains("session=fox") == false)
    stage.w.closePane(stage.pane)
    try? await WKWebsiteDataStore.remove(forIdentifier: id)
  }

  /// Runs in two processes: the first signs in, the second is still signed in.
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_COOKIE_PROOF"] != nil))
  func aSignInSurvivesARestart() async throws {
    let words = try #require(ProcessInfo.processInfo.environment["FOX_COOKIE_PROOF"]).split(separator: " ").map(String.init)
    BrowserData.id = UUID(uuidString: words[1])
    defer { BrowserData.id = nil }
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    stage.browser.keepsData = true
    try await stage.load(site.url(words[0] == "write" ? "/sign-in" : "/"))
    let store = try #require(stage.browser.page?.configuration.websiteDataStore)
    if words[0] == "write" {
      try await until { await store.httpCookieStore.allCookies().count == 1 }
      try await Task.sleep(for: .seconds(3))
    } else {
      #expect(site.requests.contains { $0.contains("session=fox") })
      await BrowserData.clear(store)
    }
  }

  @Test func theLastPagesStandInTheEmptyBrowser() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    try await stage.load(site.url("/third"))
    try await stage.load(site.url("/api/assets/key/map.html"))
    let history = stage.w.browserHistory
    try await until { history.recent("trail").first?.title != nil }
    #expect(history.recent("trail").map(\.title) == ["Page /third", "Page /second"])
    stage.w.closePane(stage.pane)
    stage.w.browserPreviews = [:]
    let empty = try #require(stage.w.showBrowser())
    stage.w.layoutSubtreeIfNeeded()
    #expect(empty !== stage.browser && !empty.recents.isHidden && empty.recents.rows.count == 2)
    #expect(empty.empty.alignment == .left && empty.recents.frame.maxY <= empty.empty.frame.minY && empty.bounds.contains(empty.recents.frame))
    let row = try #require(empty.recents.rows.first)
    #expect(row.open.accessibilityLabel() == "Page /third, localhost:\(site.port)/third")
    #expect(row.remove.accessibilityLabel() == "Remove localhost:\(site.port)/third from the list")
    row.remove.invoke()
    stage.w.layoutSubtreeIfNeeded()
    #expect(empty.recents.rows.count == 1 && history.recent("trail").count == 1)
    empty.recents.rows.first?.open.invoke()
    try await until { empty.page?.title == "Page /second" }
    stage.w.layoutSubtreeIfNeeded()
    #expect(empty.recents.isHidden && empty.page?.url == site.url("/second"))
  }

  @Test func theListOfPagesIsBoundedAndKnowsThisComputer() throws {
    var saved = [String: [BrowserVisit]]()
    let history = BrowserHistory { saved = $0 }
    for number in 0..<60 { history.add(try #require(URL(string: "https://example.com/\(number)")), title: nil, project: "a", at: Date(timeIntervalSince1970: Double(number))) }
    #expect(history.visits["a"]?.count == 50 && history.recent("a").count == 8 && history.recent("a").first?.place == "example.com/59")
    history.add(try #require(URL(string: "http://127.0.0.1:5173/")), title: "Shop", project: "a")
    history.add(try #require(URL(string: "http://localhost:5173/")), title: "", project: "a")
    #expect(history.recent("a").filter { $0.title == "Shop" }.count == 1)
    for number in 0..<25 { history.add(try #require(URL(string: "https://example.com/")), title: nil, project: "p\(number)", at: .now.addingTimeInterval(Double(number))) }
    #expect(history.visits.count == 20 && history.visits["a"] == nil && saved == history.visits)
  }

  @Test func aPageWithSoundCanBeMuted() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url())
    let browser = stage.browser, page = try #require(browser.page)
    #expect(stage.menu("Mute") == nil)
    _ = try await page.evaluateJavaScript("""
      (() => {
        const rate = 8000, n = rate * 20, b = new Uint8Array(44 + n).fill(128), v = new DataView(b.buffer);
        const put = (at, text) => [...text].forEach((c, i) => b[at + i] = c.charCodeAt(0));
        put(0, "RIFF"); v.setUint32(4, 36 + n, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
        v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
        put(36, "data"); v.setUint32(40, n, true);
        window.sound = new Audio(URL.createObjectURL(new Blob([b], { type: "audio/wav" })));
        window.sound.play(); return 1;
      })()
      """)
    try await until { browser.sound.playing }
    #expect(browser.sound.playing)
    run(stage.menu("Mute"))
    try await until { try await page.evaluateJavaScript("window.sound.muted") as? Bool == true }
    _ = try await page.evaluateJavaScript("window.sound.muted = false; 1")
    try await until { try await page.evaluateJavaScript("window.sound.muted") as? Bool == true }
    #expect(try await page.evaluateJavaScript("window.sound.muted && !window.sound.paused") as? Bool == true)
    #expect(stage.menu("Mute") == nil && stage.menu("Unmute") != nil)
    run(stage.menu("Unmute"))
    try await until { try await page.evaluateJavaScript("window.sound.muted") as? Bool == false }
    _ = try await page.evaluateJavaScript("window.sound.pause(); 1")
    try await until { !browser.sound.playing }
    #expect(!browser.sound.playing && stage.menu("Mute") == nil && stage.menu("Unmute") == nil)
  }

  @Test func aPictureOfThePageGoesToTheMessage() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    #expect(stage.menu("Picture of the Page")?.isEnabled == false)
    try await stage.load(site.url())
    run(stage.menu("Picture of the Page"))
    try await until { stage.w.chatDraft("one").files.count == 1 }
    #expect(stage.w.chatDraft("one").files.map(\.name) == ["localhost.png"])
    _ = try await stage.browser.page?.evaluateJavaScript("window.open('/second', '_blank'); 1")
    try await until { stage.w.tabs.ids.count == 2 && stage.w.focusedBrowser?.page?.title == "Page /second" }
    let alone = try #require(stage.w.focusedBrowser)
    var copied: Data?
    alone.copyPicture = { copied = $0 }
    stage.w.layoutSubtreeIfNeeded()
    alone.takePicture()
    try await until { copied != nil }
    #expect(copied.flatMap(NSImage.init(data:)) != nil && stage.w.chatDraft("one").files.count == 1)
  }

  @Test func theMenuHoldsWhatTheBarDoesNot() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    #expect(stage.browser.pageMenu().items.map(\.title) == ["Open in Your Browser", "Find in Page", "Reload Without Cache",
      "Picture of the Page", "Page Size", "", "Clear Website Data…"])
    let opened = Outside.recorded.count
    run(stage.menu("Open in Your Browser"))
    #expect(Array(Outside.recorded.dropFirst(opened)) == [site.url("/second")])
    let larger = try #require(stage.menu("Page Size")?.submenu?.items.first)
    run(larger)
    run(larger)
    #expect(stage.menu("Page Size")?.title == "Page Size · 120%" && abs((stage.browser.page?.pageZoom ?? 0) - 1.2) < 0.001)
    run(stage.menu("Page Size")?.submenu?.items.last)
    #expect(stage.menu("Page Size")?.title == "Page Size")
    let names = [stage.browser.back, stage.browser.forward, stage.browser.reload, stage.browser.more].map { $0.accessibilityLabel() ?? "" }
    #expect(names == ["Back", "Forward", "Reload", "More"])
  }

  @Test func aNarrowPaneKeepsRoomForTheAddress() {
    let browser = Browser(Style(Preferences()))
    browser.frame = NSRect(x: 0, y: 0, width: 300, height: 500)
    browser.layoutSubtreeIfNeeded()
    #expect(browser.address.frame.width >= 160 && browser.forward.isHidden && browser.bounds.contains(browser.more.frame))
    #expect(browser.address.frame.maxX <= (browser.sendButton?.frame.minX ?? 0))
    browser.frame.size.width = 600
    browser.layoutSubtreeIfNeeded()
    #expect(!browser.forward.isHidden && browser.more.frame.minX >= (browser.sendButton?.frame.maxX ?? 600))
  }

  @Test func theBrowserMenuSpeaksTheLanguageOfFox() {
    let before = NativeStrings.choice
    defer { NativeStrings.choice = before }
    for language in NativeStrings.languages where language != "en" {
      NativeStrings.choice = language
      for words in ["Stop", "More", "Open in Your Browser", "Reload Without Cache", "Picture of the Page", "Page Size", "Larger", "Smaller",
        "Actual Size", "Mute", "Unmute", "Clear Website Data…", "Clear website data?", "You will be signed out of every website in Fox.",
        "Clear Data", "Website data cleared.", "Message from %@", "Message from this page", "Recently used", "Remove %@ from the list",
        "Show in Browser", "Picture copied.", "Could not take a picture of this page.", "Could not open this file.", "Find in Page", "Browser"]
      where !(words == "Browser" || words == "Stop") {
        #expect(NativeStrings.text(words) != words, "\(language): \(words)")
      }
    }
  }

  @Test func aProjectPageOpensInTheBrowserPane() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    let files = ProjectFilesView(LandingServer([:]), chat: "one", style: Style(Preferences()), local: true)
    files.frame = NSRect(x: 0, y: 0, width: 800, height: 500)
    var asked = [String]()
    files.showInBrowser = { asked.append($0) }
    for (path, page) in [("site/index.html", true), ("map.svg", true), ("guide.pdf", true), ("Sources/MapCamera.swift", false)] {
      files.reload(path: path)
      await files.load?.value
      files.layoutSubtreeIfNeeded()
      #expect(files.globe.isHidden == !page, "\(path)")
      if page { files.globe.invoke() }
    }
    #expect(asked == ["site/index.html", "map.svg", "guide.pdf"] && files.globe.accessibilityLabel() == "Show in Browser")
    let app = Application(server: WorkspacePictureServer(), live: false,
      destination: Destination(base: site.url(), environmentID: "here", local: true))
    defer { app.main.close() }
    let w = app.workspace
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "one", projectID: "trail", title: "One", status: .idle, updatedAt: .now)]))
    w.open("one")
    w.openFileInBrowser("site/index.html", chat: "one")
    await w.opensFile?.value
    let browser = try #require(w.leaves.first { $0.isBrowser }.flatMap { w.panes[$0]?.content as? Browser })
    try await until { browser.page?.isLoading == false && site.count("/api/assets/key/site/index.html") == 1 }
    #expect(browser.page?.url == site.url("/api/assets/key/site/index.html"))
    #expect(w.openPageAddresses().isEmpty)
  }
}

/// What the browser pane already did, with a test for each line.
@Suite(.serialized, .timeLimit(.minutes(2))) @MainActor struct BrowserProofTests {
  @Test func theTabOfASplitKeepsTheChatAndThePaneNamesThePage() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    let tab = try #require(stage.w.tabs.active)
    #expect(stage.w.tabSubject(tab) == .chat("one") && stage.w.paneTitle(.chat("one")) == "One")
    #expect(stage.w.paneTitle(stage.pane) == "Page /second")
  }

  @Test func findLooksThroughTheLoadedPage() async throws {
    let site = try await SiteServer(), stage = try BrowserStage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url())
    let browser = stage.browser, page = try #require(browser.page)
    browser.showFind()
    #expect(browser.finding)
    browser.findField.stringValue = "Ridge"
    browser.stepFind(1)
    try await until { try await page.evaluateJavaScript("getSelection().toString()") as? String == "Ridge" }
    #expect(try await page.evaluateJavaScript("getSelection().toString()") as? String == "Ridge" && browser.findResult.stringValue.isEmpty)
    browser.findField.stringValue = "Glacier"
    browser.stepFind(1)
    try await until { !browser.findResult.stringValue.isEmpty }
    #expect(browser.findResult.stringValue == "No matches")
  }

  @Test func aBrowserPaneMovesToItsOwnWindowWithItsPage() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let site = try await SiteServer()
    let app = Application(server: FixtureServer(sample: true), live: false)
    defer { site.stop(); app.children.forEach { $0.main.close() }; app.main.close() }
    let w = app.workspace
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
    w.tabs = Tabs()
    let tab = w.tabs.insert(.pane(.chat("a")))
    w.displayTab()
    let browser = try #require(w.showBrowser()), pane = try #require(w.leaves.first { $0.isBrowser })
    browser.open(site.url("/second"))
    try await until { browser.page?.title == "Page /second" }
    app.detach(tab, pane)
    let child = try #require(app.children.first).workspace
    #expect(w.leaves == [.chat("a")] && child.leaves == [pane])
    #expect(child.panes[pane]?.content === browser && browser.page?.url == site.url("/second"))
    _ = try await browser.page?.evaluateJavaScript("window.open('/third', '_blank'); 1")
    try await until { child.tabs.ids.count == 2 }
    #expect(child.tabs.ids.count == 2 && w.tabs.ids.count == 1)
  }

  @Test func theMenuCommandsDriveTheFocusedPage() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let site = try await SiteServer()
    let app = Application(server: FixtureServer(sample: true), live: false)
    defer { site.stop(); app.main.close() }
    let w = app.workspace
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
    w.open("a")
    let browser = try #require(w.showBrowser())
    let commands = Dictionary(w.commands.map { ($0.title, $0) }) { first, _ in first }
    browser.open(site.url("/second"))
    try await until { browser.page?.title == "Page /second" && !browser.loading }
    browser.open(site.url("/third"))
    try await until { browser.page?.title == "Page /third" && !browser.loading }
    w.focus(w.leaves.first { $0.isBrowser })
    try #require(commands["Back in Browser"]).run()
    try await until { browser.page?.title == "Page /second" && !browser.loading }
    #expect(browser.page?.url == site.url("/second"))
    try #require(commands["Forward in Browser"]).run()
    try await until { browser.page?.title == "Page /third" && !browser.loading }
    #expect(browser.page?.url == site.url("/third"))
    let asked = site.count("/third"), reload = try #require(commands["Reload Preview"])
    #expect(reload.key == "r" && reload.flags == .command)
    reload.run()
    try await until { site.count("/third") > asked }
    #expect(site.count("/third") == asked + 1)
    let fresh = try #require(commands["Reload Without Cache"])
    #expect(fresh.key == "r" && fresh.flags == [.command, .shift])
  }

  @Test func aForwardedPortOpensInTheBrowserOfTheMac() async throws {
    let forwards = PalettePortForwards()
    defer { forwards.stopAll() }
    let server = try RemoteServer(base: try #require(URL(string: "http://127.0.0.1:9")), credential: .bearer("fixture"),
      model: FoxModel(instanceId: "codex", model: "gpt-5.6-sol"))
    var local: UInt16?
    forwards.start(4173, server: server, ready: { local = $0 }, report: { _ in })
    try await until { local != nil }
    let port = try #require(local)
    let row = try #require(forwards.level {}.commands.first)
    let open = try #require(row.next?().commands.first { $0.title == "Open in browser" })
    let before = Outside.recorded.count
    open.run()
    #expect(Outside.recorded.dropFirst(before).map(\.absoluteString) == ["http://127.0.0.1:\(port)/"])
  }
}

extension WorkspacePictureServer {
  func filePage(_ path: String, chat: String) async throws -> String {
    guard path.hasPrefix("fresh/") else { return "/api/assets/key/" + path }
    return "/api/assets/key\(FilePages.asked.withLock { $0 += 1; return $0 })/" + path
  }
}
#endif
