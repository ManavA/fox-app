#if FOX_STORE_ENGINE
  import AppKit
  import FoxKit
  import Testing

  @testable import FoxMac

  @MainActor private func defaults() throws -> UserDefaults {
    let name = "store-engine-" + UUID().uuidString
    let found = try #require(UserDefaults(suiteName: name))
    found.removePersistentDomain(forName: name)
    return found
  }

  @MainActor @Test func openedFoldersComeBackAfterARestart() throws {
    let defaults = try defaults()
    var opened = [String]()
    var gone = Set<String>()
    let ports = FolderAccess.Ports(
      save: { Data($0.path.utf8) },
      find: { data in
        let path = String(decoding: data, as: UTF8.self)
        return gone.contains(path) ? nil : (URL(filePath: path), false)
      },
      open: { opened.append($0.path); return true })
    let first = FolderAccess(defaults, ports: ports)
    first.restore()
    try first.keep(URL(filePath: "/work/one"))
    try first.keep(URL(filePath: "/work/one/inside"))
    try first.keep(URL(filePath: "/work/two"))
    #expect(first.covers("/work/one/a/b") && !first.covers("/work/one-more") && !first.covers("/work"))

    gone = ["/work/two"]
    let second = FolderAccess(defaults, ports: ports)
    second.restore()
    second.restore()
    #expect(opened == ["/work/one"] && second.folders.map(\.path) == ["/work/one"])

    gone = []
    let third = FolderAccess(defaults, ports: ports)
    third.restore()
    #expect(third.folders.map(\.path) == ["/work/one", "/work/two"])
  }

  @MainActor @Test func theFirstPageOffersThisMacBeforeAnotherComputer() {
    let page = StoreWelcome()
    page.frame = NSRect(x: 0, y: 0, width: 680, height: 640)
    var used = 0
    page.useThisMac = { used += 1 }
    page.layoutSubtreeIfNeeded()
    #expect(!page.start.isHidden && !page.other.isHidden && page.start.frame.maxY <= page.other.frame.minY)
    #expect(page.other.frame.maxY <= page.sample.frame.minY)
    page.start.invoke()
    #expect(used == 1 && page.page == .welcome)
    page.showLocalProblem("No room")
    page.layoutSubtreeIfNeeded()
    #expect(page.instructions.stringValue == "No room" && !page.start.isHidden)
    page.other.invoke()
    page.layoutSubtreeIfNeeded()
    #expect(page.page == .connect && page.other.isHidden)
  }

  @MainActor @Test func theSignInOpensEachPageOnce() throws {
    let card = StoreSignIn(Style(Preferences()), server: nil)
    var pages = [String]()
    card.open = { pages.append($0.absoluteString) }
    card.found("unauthenticated")
    #expect(card.status == .signedOut)
    func answer(_ phase: String, _ url: String) throws -> AgentSignIn {
      try JSONDecoder().decode(AgentSignIn.self, from: Data(
        #"{"phase":"\#(phase)","flowId":"f","interaction":{"id":"browser","type":"browser","url":"\#(url)"}}"#.utf8))
    }
    card.found(try answer("waiting", "https://auth.openai.com/a"))
    card.found(try answer("waiting", "https://auth.openai.com/a"))
    card.found(try answer("waiting", "file:///etc/passwd"))
    #expect(pages == ["https://auth.openai.com/a"] && card.status == .waiting(nil))
    card.found("unauthenticated")
    #expect(card.status == .waiting(nil))
    card.found("authenticated")
    #expect(card.status == .ready)
  }

  @MainActor @Test func theStoreEngineFindsGitAndEndsWithTheApp() {
    let path = Engine.sandboxPath("/Fox/bin").split(separator: ":").map(String.init)
    #expect(path.first == "/Fox/bin")
    #expect(path.firstIndex(of: "/Library/Developer/CommandLineTools/usr/bin")! < path.firstIndex(of: "/usr/bin")!)
    #expect(!Engine.outlivesTheApp)
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_STORE_ENGINE_PICTURES"] != nil))
  @MainActor func storeEnginePictures() throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_STORE_ENGINE_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    func picture(_ name: String, _ view: NSView) throws {
      view.frame = NSRect(x: 0, y: 0, width: 680, height: 640)
      view.layoutSubtreeIfNeeded()
      let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: image)
      try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + ".png"))
    }
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 680, height: 640), styleMask: .borderless,
      backing: .buffered, defer: false)
    try picture("first", StoreWelcome())
    let here = Destination(base: URL(string: "http://127.0.0.1:1")!, environmentID: "here", local: true)
    let app = Application(server: FixtureServer(sample: true), live: false, window: window, destination: here)
    let page = FirstRunPage(app, progress: FirstRunProgress(try defaults()), step: .agents)
    #expect(page.steps == [.look, .agents, .done])
    try picture("agents", page)
    let card = try #require(descendants(page).compactMap { $0 as? StoreSignIn }.first)
    card.found("unauthenticated")
    try picture("agents-signed-out", page)
    card.found("authenticated")
    try picture("agents-ready", page)
  }

  @MainActor private func descendants(_ view: NSView) -> [NSView] {
    view.subviews + view.subviews.flatMap(descendants)
  }
#endif
