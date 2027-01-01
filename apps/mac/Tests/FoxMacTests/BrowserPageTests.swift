import AppKit
import Testing
import WebKit
import os

@testable import FoxKit
@testable import FoxMac

@MainActor private func until(_ seconds: Double = 6, _ done: @MainActor () async throws -> Bool) async throws {
  let end = ContinuousClock.now + .seconds(seconds)
  while ContinuousClock.now < end {
    if try await done() { return }
    try await Task.sleep(for: .milliseconds(20))
  }
}

@MainActor private func inside<T: NSView>(_ view: NSView, _ type: T.Type) -> [T] {
  view.subviews.flatMap { [$0 as? T].compactMap { $0 } + inside($0, type) }
}

@MainActor private func stopButton(_ dialog: PageDialog?) -> SoftButton? {
  dialog.flatMap { inside($0, SoftButton.self).first { $0.title == "Stop Messages" } }
}

private let quietSound = """
  (() => {
    const rate = 8000, n = rate * 20, b = new Uint8Array(44 + n).fill(128), v = new DataView(b.buffer);
    const put = (at, text) => [...text].forEach((c, i) => b[at + i] = c.charCodeAt(0));
    put(0, "RIFF"); v.setUint32(4, 36 + n, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    put(36, "data"); v.setUint32(40, n, true);
    window.sound = new Audio(URL.createObjectURL(new Blob([b], { type: "audio/wav" })));
    window.sound.play(); return 1;
  })()
  """

@Suite(.serialized, .timeLimit(.minutes(3))) @MainActor struct BrowserPageTests {
  private func stage(_ size: NSSize = NSSize(width: 1200, height: 760)) throws -> BrowserStage {
    let stage = try BrowserStage(size: size)
    #if FOX_STORE
      stage.browser.allowsChatPreview = true
    #endif
    return stage
  }

  private func say(_ page: WKWebView?, _ script: String) async throws {
    _ = try await page?.evaluateJavaScript(script + "; 1")
  }

  @Test func aPageThatAsksWithoutEndCanBeLeft() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    let browser = stage.browser
    func trap() async throws {
      browser.open(site.url("/ask"))
      try await until { browser.dialog != nil && browser.loading }
      #expect(browser.dialog != nil)
    }
    try await trap()
    let asked = site.count("/ask")
    browser.refresh()
    try await until { site.count("/ask") > asked && browser.dialog != nil }
    #expect(site.count("/ask") == asked + 1)
    browser.open(site.url("/second"))
    try await until { browser.page?.title == "Page /second" }
    #expect(browser.page?.url == site.url("/second") && browser.dialog == nil)
    try await trap()
    browser.stop()
    try await until { browser.page == nil }
    stage.w.layoutSubtreeIfNeeded()
    #expect(browser.page == nil && browser.dialog == nil && !browser.loading)
    #expect(!browser.empty.isHidden && !browser.tryAgain.isHidden && browser.empty.stringValue == "This page does not stop asking.")
  }

  @Test func thePersonCanStopTheMessagesOfAPage() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    let browser = stage.browser
    browser.open(site.url("/ask"))
    try await until { browser.dialog != nil }
    let first = try #require(browser.dialog)
    #expect(stopButton(first) == nil)
    first.confirm.invoke()
    try await until { browser.dialog != nil && browser.dialog !== first }
    try #require(stopButton(browser.dialog)).invoke()
    try await Task.sleep(for: .milliseconds(300))
    #expect(browser.dialog == nil)
    browser.open(site.url("/third"))
    try await until { browser.page?.title == "Page /third" }
    #expect(browser.page?.url == site.url("/third"))
    try await say(browser.page, "setTimeout(() => alert('Hello'), 0)")
    try await until { browser.dialog != nil }
    #expect(browser.dialog != nil && stopButton(browser.dialog) == nil)
  }

  @Test func oneMessageDoesNotCostThePageItsView() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    let page = stage.browser.page
    try await say(page, "setTimeout(() => alert('Saved'), 0)")
    try await until { stage.browser.dialog != nil }
    stage.browser.refresh()
    try await until { site.count("/second") == 2 }
    #expect(site.count("/second") == 2 && stage.browser.page === page && stage.browser.dialog == nil)
  }

  @Test func aLongMessageScrolls() async throws {
    let stage = try stage(NSSize(width: 1200, height: 420))
    defer { stage.window.close() }
    let text = (1...400).map { "Line \($0) of the terms." }.joined(separator: "\n")
    stage.browser.ask(.init(title: "Terms", message: text)) { _, _ in }
    stage.w.layoutSubtreeIfNeeded()
    let dialog = try #require(stage.browser.dialog)
    let scroll = try #require(inside(dialog, NSScrollView.self).first), words = try #require(scroll.documentView as? NSTextView)
    #expect(words.string == text)
    #expect(words.frame.height > scroll.contentSize.height * 3, "\(words.frame) \(scroll.frame) \(dialog.frame) \(words.string.count)")
    #expect(stage.browser.bounds.contains(dialog.convert(dialog.confirm.bounds, from: dialog.confirm).offsetBy(dx: 0, dy: dialog.frame.minY)))
    let before = scroll.contentView.bounds.minY
    for code in [UInt16(121), 125] {
      dialog.keyDown(with: try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: stage.window.windowNumber, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code)))
    }
    #expect(scroll.contentView.bounds.minY > before)
    dialog.finish(false)
  }

  @Test func muteFollowsAPageThatChangesItsAddress() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url())
    let sound = stage.browser.sound, page = stage.browser.page
    try await say(page, "history.pushState(null, '', '/watch?v=1')")
    _ = try await page?.evaluateJavaScript(quietSound)
    try await until { sound.playing }
    #expect(sound.playing)
    try await say(page, "history.pushState(null, '', '/home'); window.sound.pause()")
    try await until { !sound.playing }
    #expect(!sound.playing)
  }

  @Test func muteHoldsOnAPageThatComesBack() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    let browser = stage.browser
    try await say(browser.page, "window.kept = true")
    try await stage.load(site.url("/third"))
    browser.sound.mute(true)
    browser.page?.goBack()
    try await until { browser.page?.url == site.url("/second") && browser.page?.isLoading == false }
    #expect(try await browser.page?.evaluateJavaScript("window.kept === true") as? Bool == true)
    _ = try await browser.page?.evaluateJavaScript(quietSound)
    try await until { browser.sound.playing }
    #expect(browser.sound.playing)
    #expect(try await browser.page?.evaluateJavaScript("window.sound.muted") as? Bool == true)
    browser.sound.mute(false)
    try await until { try await browser.page?.evaluateJavaScript("window.sound.muted") as? Bool == false }
    #expect(try await browser.page?.evaluateJavaScript("window.sound.muted") as? Bool == false)
  }

  @Test func reloadAfterStopLoadsTheTypedAddress() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    let browser = stage.browser
    browser.open(site.url("/slow"))
    try await until { site.count("/slow") == 1 && browser.loading }
    browser.stop()
    try await until { browser.page?.isLoading == false }
    #expect(browser.address.stringValue == site.url("/slow").absoluteString)
    browser.refresh()
    try await until { site.count("/slow") == 2 }
    #expect(site.count("/slow") == 2 && site.count("/second") == 1)
    browser.stop()
    try await stage.load(site.url("/third"))
    browser.refresh()
    try await until { site.count("/third") == 2 }
    #expect(site.count("/third") == 2)
  }

  @Test func aDownloadIsSavedAndThePageStays() async throws {
    let site = try await SiteServer(), stage = try stage()
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-download-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { site.stop(); stage.window.close(); try? FileManager.default.removeItem(at: folder) }
    try await stage.load(site.url("/links"))
    let browser = stage.browser, file = folder.appending(path: "mine.zip")
    try Data("old".utf8).write(to: file)
    var asked = [(name: String, folder: URL?)](), answer: URL? = file
    browser.saveFile = { panel, window, done in
      asked.append((panel.nameFieldStringValue, panel.directoryURL))
      #expect(window === stage.window)
      done(answer)
    }
    let opened = Outside.recorded.count
    try await say(browser.page, "location.href = '/zip'")
    try await until { (try? Data(contentsOf: file)) == Data("trail files".utf8) }
    #expect(try Data(contentsOf: file) == Data("trail files".utf8))
    #expect(asked.map(\.name) == ["trails.zip"])
    #expect(asked.first?.folder?.standardizedFileURL == FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first?.standardizedFileURL)
    #expect(getxattr(file.path, "com.apple.quarantine", nil, 0, 0, 0) > 0)
    try await Task.sleep(for: .seconds(2.5))
    #expect(site.count("/zip") == 1 && Outside.recorded.count == opened)
    #expect(browser.page?.isHidden == false && browser.tryAgain.isHidden && browser.page?.url == site.url("/links"))
    #expect(browser.address.stringValue == site.url("/links").absoluteString)
    answer = nil
    try await say(browser.page, "location.href = '/zip'")
    try await until { asked.count == 2 }
    try await Task.sleep(for: .milliseconds(300))
    #expect(asked.count == 2 && (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) == ["mine.zip"])
    let privateName = "help@example.org.txt"
    let privateFile = folder.appending(path: privateName)
    answer = privateFile
    ScreenMask.on = true
    defer { ScreenMask.on = false }
    try await say(browser.page, "const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['route'])); a.download = '\(privateName)'; a.click()")
    try await until { FileManager.default.fileExists(atPath: privateFile.path) }
    #expect(asked.last?.name == privateName && (try? Data(contentsOf: privateFile)) == Data("route".utf8))
    stage.w.layoutSubtreeIfNeeded()
    let notice: NSTextField = stage.w.notice.label
    #expect(notice is MaskingLabel)
    #expect(notice.stringValue == NativeStrings.format("%@ was saved.", privateName))
  }

  @Test func theListOfPagesHoldsNoSecrets() throws {
    var saved = [String: [BrowserVisit]]()
    let old = BrowserVisit(url: "https://example.com/reset?token=SECRET", title: "Reset", at: .now)
    let local = BrowserVisit(url: "http://localhost:5173/map?zoom=3", title: "Map", at: .now)
    let history = BrowserHistory(["a": [old, .init(url: "https://example.com/reset#key=SECRET", title: nil, at: .distantPast), local]]) { saved = $0 }
    #expect(saved["a"]?.map(\.url) == ["https://example.com/reset", "http://localhost:5173/map?zoom=3"])
    history.add(try #require(URL(string: "https://example.com:8443/callback?code=SECRET#access_token=SECRET")), title: "Done", project: "a")
    #expect(history.recent("a").first?.url == "https://example.com:8443/callback")
    #expect(try !String(decoding: JSONEncoder().encode(saved), as: UTF8.self).contains("SECRET"))
    history.clear()
    #expect(history.visits.isEmpty && saved.isEmpty)
  }

  @Test func clearWebsiteDataEmptiesTheList() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/second"))
    try await until { !stage.w.browserHistory.visits.isEmpty }
    stage.browser.clearData()
    await stage.browser.clearing?.value
    try await until { site.count("/second") == 2 && stage.browser.page?.isLoading == false }
    try await Task.sleep(for: .milliseconds(200))
    #expect(stage.w.browserHistory.visits.isEmpty)
    try await stage.load(site.url("/third"))
    try await until { !stage.w.browserHistory.visits.isEmpty }
    #expect(stage.w.browserHistory.recent("trail").map(\.title) == ["Page /third"])
  }

  @Test func aCommandClickOpensATabBehindInEveryEdition() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/links"))
    try stage.click(NSPoint(x: 50, y: 80), .command)
    try await until { stage.w.tabs.ids.count == 2 && site.count("/third") == 1 }
    #expect(stage.w.tabs.ids.count == 2 && stage.browser.page?.url == site.url("/links"))
  }

  @Test func theMenuShowsOnlyKeysThatWork() throws {
    let app = Application(server: FixtureServer(sample: true), live: false)
    defer { app.main.close() }
    let w = app.workspace
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
    w.open("a")
    let row = try #require(w.showBrowser()?.pageMenu().items.first { $0.title == "Reload Without Cache" })
    let command = w.commands.first { $0.title == "Reload Without Cache" }
    #expect(row.keyEquivalent == command?.key ?? "")
    #if FOX_STORE
      #expect(row.keyEquivalent.isEmpty)
    #else
      #expect(row.keyEquivalent == "r" && row.keyEquivalentModifierMask == [.command, .shift])
    #endif
  }

  @Test func aPageOfANewChatNamesItsFolder() async throws {
    let server = try RemoteServer(base: try #require(URL(string: "http://127.0.0.1:9")), credential: .bearer("fixture"),
      model: FoxModel(instanceId: "codex", model: "gpt-5.6-sol"))
    server.draftFolders.withLock { $0["draft"] = "/sample/trail-map" }
    #expect(await server.pageResource("site/index.html", chat: "draft")
      == ["_tag": "draft-workspace-file", "cwd": "/sample/trail-map", "path": "site/index.html"])
    #expect(await server.pageResource("site/index.html", chat: "one")
      == ["_tag": "workspace-file", "threadId": "one", "path": "site/index.html"])
  }

  // MARK: Windows that a page opens

  private func popup(_ stage: BrowserStage, _ site: SiteServer, _ path: String = "/links") async throws -> (NSWindow, Browser) {
    try await stage.load(site.url("/links"))
    try await say(stage.browser.page, "window.box = window.open('\(path)', 'sign', 'width=420,height=500')")
    try await until { stage.w.pagePopups.count == 1 }
    let window = try #require(stage.w.pagePopups.first), child = try #require(window.contentView as? Browser)
    try await until { child.page?.url == site.url(path) && child.page?.isLoading == false }
    return (window, child)
  }

  @Test func aPopupTitleFollowsThePrivacySwitch() async throws {
    let site = try await SiteServer(), stage = try stage()
    ScreenMask.on = false
    defer { ScreenMask.on = false; site.stop(); stage.window.close() }
    let (window, child) = try await popup(stage, site)
    defer { window.close() }
    try await say(child.page, "document.title = 'Open with help@example.org'")
    try await until { window.title == "Open with help@example.org" }
    ScreenMask.on = true
    #expect(window.title == "Open with •••")
    try await say(child.page, "document.title = 'Continue with help@example.org'")
    try await until { child.page?.title == "Continue with help@example.org" }
    #expect(window.title == "Continue with •••")
    ScreenMask.on = false
    #expect(window.title == "Continue with help@example.org")
  }

  @Test func anEmptyWindowGetsItsAddressLater() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    try await stage.load(site.url("/links"))
    try await say(stage.browser.page, "window.box = window.open('', 'login', 'width=480,height=640')")
    try await until { stage.w.pagePopups.count == 1 }
    let child = try #require(stage.w.pagePopups.first?.contentView as? Browser)
    #expect(try await stage.browser.page?.evaluateJavaScript("window.box !== null") as? Bool == true)
    #expect(child.address.stringValue.isEmpty)
    try await say(stage.browser.page, "window.box.location = '/second'")
    try await until { child.page?.title == "Page /second" }
    #expect(child.page?.url == site.url("/second") && child.address.stringValue == site.url("/second").absoluteString)
    try await say(stage.browser.page, "window.tab = window.open(); window.tab.location = '/third'")
    try await until { stage.w.focusedBrowser?.page?.title == "Page /third" }
    #expect(stage.w.tabs.ids.count == 2 && stage.w.focusedBrowser?.page?.url == site.url("/third"))
  }

  @Test func aClosedWindowEndsItsPage() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    weak var page: WKWebView?
    do {
      let (window, child) = try await popup(stage, site)
      page = child.page
      #expect(try await stage.browser.page?.evaluateJavaScript("window.box.closed") as? Bool == false)
      window.close()
    }
    #expect(stage.w.pagePopups.isEmpty)
    try await until { page == nil }
    #expect(page == nil)
    try await until { try await stage.browser.page?.evaluateJavaScript("window.box.closed") as? Bool == true }
    #expect(try await stage.browser.page?.evaluateJavaScript("window.box.closed") as? Bool == true)
  }

  @Test func aLinkInAPopupOpensATab() async throws {
    let site = try await SiteServer(), stage = try stage()
    defer { site.stop(); stage.window.close() }
    let (_, child) = try await popup(stage, site)
    try await say(child.page, "document.getElementById('blank').click()")
    try await until { stage.w.tabs.ids.count == 2 && stage.w.focusedBrowser?.page?.title == "Page /second" }
    #expect(stage.w.tabs.ids.count == 2 && stage.w.focusedBrowser?.page?.url == site.url("/second"))
    #expect(child.page?.url == site.url("/links") && stage.w.pagePopups.count == 1)
  }

  @Test func aDownloadInANewTabLeavesNoEmptyTab() async throws {
    let site = try await SiteServer(), stage = try stage()
    let file = FileManager.default.temporaryDirectory.appending(path: "fox-tab-\(UUID().uuidString).zip")
    defer { site.stop(); stage.window.close(); try? FileManager.default.removeItem(at: file) }
    try await stage.load(site.url("/links"))
    stage.browser.saveFile = { _, _, done in done(file) }
    try await say(stage.browser.page, "window.open('/zip', '_blank')")
    try await until { FileManager.default.fileExists(atPath: file.path) && stage.w.tabs.ids.count == 1 }
    #expect(try Data(contentsOf: file) == Data("trail files".utf8) && stage.w.tabs.ids.count == 1)
  }

  #if !FOX_STORE
    @Test func keysInAPopupActOnThePopup() async throws {
      let site = try await SiteServer()
      let app = Application(server: FixtureServer(sample: true), live: false)
      defer { Application.popup = Application.keyPopup; site.stop(); app.main.close() }
      let w = app.workspace
      w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
        chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
      w.open("a")
      let opener = try #require(w.showBrowser())
      opener.open(site.url("/links"))
      try await until { opener.page?.title == "Links" && !opener.loading }
      w.focus(w.leaves.first { $0.isBrowser })
      try await say(opener.page, "window.box = window.open('/second', 'sign', 'width=420,height=500')")
      try await until { w.pagePopups.count == 1 }
      let window = try #require(w.pagePopups.first), child = try #require(window.contentView as? Browser)
      try await until { child.page?.title == "Page /second" && !child.loading }
      Application.popup = { window }
      func press(_ title: String) throws {
        let item = NSMenuItem()
        item.tag = try #require(w.commands.firstIndex { $0.title == title })
        app.command(item)
      }
      try press("Reload Preview")
      try await until { site.count("/second") == 2 && !child.loading }
      try press("Reload Without Cache")
      try await until { site.count("/second") == 3 && !child.loading }
      #expect(site.count("/second") == 3 && site.count("/links") == 1)
      child.open(site.url("/third"))
      try await until { child.page?.title == "Page /third" && !child.loading }
      try press("Back in Browser")
      try await until { child.page?.title == "Page /second" && !child.loading }
      #expect(child.page?.url == site.url("/second"))
      try press("Forward in Browser")
      try await until { child.page?.title == "Page /third" && !child.loading }
      #expect(child.page?.url == site.url("/third"))
      try press("Larger Text")
      #expect(abs((child.page?.pageZoom ?? 0) - 1.1) < 0.001 && opener.page?.pageZoom == 1)
      try press("Actual Size")
      #expect(child.page?.pageZoom == 1)
      try press("Find…")
      #expect(child.finding && !opener.finding)
      let holder = app.main.firstResponder
      try press("Focus Composer")
      #expect(child.address.currentEditor() != nil && app.main.firstResponder === holder)
      Application.popup = { nil }
      try press("Reload Preview")
      try await until { site.count("/links") == 2 }
      #expect(site.count("/links") == 2)
    }

    @Test func aProjectPageGetsANewAddressWhenItLoadsAgain() async throws {
      let site = try await SiteServer()
      let app = Application(server: WorkspacePictureServer(), live: false,
        destination: Destination(base: site.url(), environmentID: "here", local: true))
      defer { site.stop(); app.main.close() }
      let w = app.workspace
      w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
        chats: [Chat(id: "one", projectID: "trail", title: "One", status: .idle, updatedAt: .now)]))
      w.open("one")
      FilePages.asked.withLock { $0 = 0 }
      w.openFileInBrowser("fresh/report.html", chat: "one")
      await w.opensFile?.value
      let browser = try #require(w.leaves.first { $0.isBrowser }.flatMap { w.panes[$0]?.content as? Browser })
      func shows(_ key: Int) async throws {
        let url = site.url("/api/assets/key\(key)/fresh/report.html")
        try await until { browser.page?.url == url && browser.page?.isLoading == false }
        #expect(browser.page?.url == url)
      }
      try await shows(1)
      browser.refresh()
      try await shows(2)
      browser.refresh(fresh: true)
      try await shows(3)
      browser.reloadAfterTurn()
      try await shows(4)
      browser.open(site.url("/second"))
      try await until { browser.page?.title == "Page /second" && !browser.loading }
      browser.refresh()
      try await until { site.count("/second") == 2 }
      #expect(site.count("/second") == 2 && FilePages.asked.withLock { $0 } == 4)
    }

    @Test func aTabFromAnotherComputerRemembersThat() async throws {
      let site = try await SiteServer(), stage = try stage()
      defer { site.stop(); stage.window.close() }
      try await stage.load(site.url("/links"))
      stage.w.browserHistory.clear()
      stage.browser.foreign = true
      try await say(stage.browser.page, "document.getElementById('blank').click()")
      try await until { stage.w.focusedBrowser?.page?.title == "Page /second" && stage.w.focusedBrowser?.loading == false }
      let child = try #require(stage.w.focusedBrowser)
      #expect(child.foreign && stage.w.hereID == nil)
      try await Task.sleep(for: .milliseconds(200))
      #expect(stage.w.browserHistory.visits.isEmpty && stage.w.openPageAddresses().isEmpty)

      let app = Application(server: WorkspacePictureServer(), live: false,
        destination: Destination(base: site.url(), environmentID: "there", local: false))
      defer { app.main.close() }
      app.workspace.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
        chats: [Chat(id: "one", projectID: "trail", title: "One", status: .idle, updatedAt: .now)]))
      app.workspace.open("one")
      let browser = try #require(app.workspace.showBrowser())
      browser.open(site.url("/third"))
      #expect(browser.foreign)
    }
  #endif
}

enum FilePages { static let asked = OSAllocatedUnfairLock(initialState: 0) }
