import AppKit
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage() throws -> (Workspace, NSWindow, Browser) {
  let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 760),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = w
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "one", projectID: "trail", title: "One", status: .idle, updatedAt: .now)]))
  w.open("one")
  let browser = try #require(w.showBrowser())
  w.layoutSubtreeIfNeeded()
  return (w, window, browser)
}

private func servers(_ list: [(Int, String)]) throws -> [TerminalDiscoveredServer] {
  try list.map { port, name in
    try JSONDecoder().decode(TerminalDiscoveredServer.self, from: Data("""
      {"url":"http://localhost:\(port)","port":\(port),"processName":"\(name)","pid":null,"terminal":null,"agent":null}
      """.utf8))
  }
}

@Test @MainActor func oneServerOpensAtOnceAndSeveralAreListed() throws {
  let (_, window, browser) = try stage()
  defer { window.close() }
  var opened = [UInt16]()
  browser.serverOpened = { opened.append($0.port) }
  browser.receiveServers([])
  #expect(browser.empty.stringValue == "Servers this chat starts show up here.")
  browser.receiveServers(try servers([(5173, "vite")]))
  #expect(opened == [5173])

  let (_, other, second) = try stage()
  defer { other.close() }
  second.serverOpened = { opened.append($0.port) }
  second.receiveServers(try servers([(5173, "vite"), (8080, "node")]))
  second.layoutSubtreeIfNeeded()
  #expect(opened == [5173])
  #expect(second.servers.rows.map(\.title) == ["localhost:5173 · vite", "localhost:8080 · node"])
  #expect(second.servers.rows.allSatisfy { $0.frame.height == 32 })
  second.servers.rows[1].invoke()
  #expect(opened == [5173, 8080])
}

@Test @MainActor func aServerNeverReplacesATypedAddress() throws {
  let (_, window, browser) = try stage()
  defer { window.close() }
  var opened = 0
  browser.serverOpened = { _ in opened += 1 }
  browser.address.stringValue = "https://example.com/map"
  browser.receiveServers(try servers([(5173, "vite")]))
  #expect(opened == 0)
}

#if !FOX_STORE
  @Test func aPickIsBoundedAndNeedsARealPlace() throws {
    let long = String(repeating: "x", count: 5000)
    let pick = try #require(PagePointer.Pick(["area": false, "rect": [1.0, 2.0, 30.0, 40.0], "tag": "button",
      "selector": long, "text": "Save\nroute", "html": long]))
    #expect(pick.selector.count == 1000 && pick.html.count == 2000 && pick.text == "Save route")
    #expect(PagePointer.Pick(["rect": [1.0, 2.0, 0.0, 40.0]]) == nil)
    #expect(PagePointer.Pick("cancel") == nil)
  }

  @Test func aPageCommentKeepsTheShapeOfTheServer() throws {
    let record = TerminalMessageContext.Record(page: "https://example.com/map", title: "Map", label: "button “Save”",
      comment: "Make it larger", selector: "#save", tag: "button", html: "<button id=save>Save</button>")
    let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(record)) as? [String: Any])
    #expect(body["kind"] as? String == "preview-annotation")
    #expect(body["comment"] as? String == "Make it larger")
    #expect((body["contextId"] as? String)?.hasPrefix("preview-annotation_") == true)
    let element = try #require((body["elements"] as? [[String: Any]])?.first)
    #expect(element["selector"] as? String == "#save")
    #expect(element["source"] is NSNull && element["componentName"] is NSNull)
    #expect(try JSONDecoder().decode(TerminalMessageContext.Record.self, from: JSONEncoder().encode(record)) == record)
  }

  @Test(.timeLimit(.minutes(1))) @MainActor func pointingAtTheRealPageFindsTheElementAndAddsAChip() async throws {
    let (w, window, browser) = try stage()
    defer { window.close() }
    browser.address.stringValue = "http://127.0.0.1:9/"
    browser.loadPage()
    let page = try #require(browser.page)
    browser.layoutSubtreeIfNeeded()
    page.stopLoading()
    page.loadHTMLString("<body style='margin:0'><button id=save style='position:absolute;left:20px;top:20px;width:120px;height:40px'>Save route</button></body>",
      baseURL: URL(string: "http://127.0.0.1:9/"))
    for _ in 0..<200 {
      if (try? await page.evaluateJavaScript("document.getElementById('save') !== null")) as? Bool == true { break }
      try await Task.sleep(for: .milliseconds(20))
    }
    var found: PagePointer.Pick?
    browser.picker.picked = { found = $0 }
    browser.picker.toggle(page)
    #expect(browser.picker.active)
    try await Task.sleep(for: .milliseconds(200))
    if let folder = ProcessInfo.processInfo.environment["FOX_SIDEBAR_PICTURES"] {
      _ = try await page.evaluateJavaScript("""
        document.elementFromPoint(60, 40).dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 60, clientY: 40 })); true
        """)
      let image = try await page.takeSnapshot(configuration: nil)
      let rep = try #require(image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)))
      try #require(rep.representation(using: .png, properties: [:])).write(to: URL(filePath: folder).appending(path: "pick.png"))
    }
    let place = page.convert(NSPoint(x: 60, y: page.isFlipped ? 40 : page.bounds.height - 40), to: nil)
    for (kind, pressure) in [(NSEvent.EventType.leftMouseDown, Float(1)), (.leftMouseUp, 0)] {
      let event = try #require(NSEvent.mouseEvent(with: kind, location: place, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: pressure))
      if kind == .leftMouseDown { page.mouseDown(with: event) } else { page.mouseUp(with: event) }
    }
    for _ in 0..<100 where found == nil { try await Task.sleep(for: .milliseconds(20)) }
    let pick = try #require(found)
    #expect(pick.selector == "#save" && pick.text == "Save route" && pick.tag == "button" && !pick.area)
    #expect(pick.rect == NSRect(x: 20, y: 20, width: 120, height: 40))
    browser.appendPageComment(.init(page: "http://127.0.0.1:9/", title: "", label: pick.label, comment: "Larger",
      selector: pick.selector, tag: pick.tag, html: pick.html), picture: nil)
    let files = w.chatDraft("one").files
    #expect(files.map(\.name) == ["button “Save route”"])
    _ = try await page.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true")
    for _ in 0..<100 where browser.picker.active { try await Task.sleep(for: .milliseconds(20)) }
    #expect(!browser.picker.active)
  }
#endif
