#if !FOX_STORE
import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

#if !FOX_STORE
/// A phone that pairs with a real server with empty data. FOX_REAL_PHONE names a program that pairs with the link
/// it gets and stays connected, for example one built from the client of an older phone app.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_REAL_PHONE"] != nil))
@MainActor struct PhoneLiveTests {
  private actor Host: PhonePairingHost {
    let server: RemoteServer
    var link: URL?
    init(_ server: RemoteServer) { self.server = server }
    func phoneAlertsSetup() async throws -> PhoneAlertsSetup { try await server.phoneAlertsSetup() }
    func phoneCode(at base: URL, for session: PhoneSession?) async throws -> PhoneCode {
      let code = try await server.phoneCode(at: base, for: session)
      link = code.url
      return code
    }
    func closePhonePairingLink(_ id: String) async throws { try await server.closePhonePairingLink(id) }
    func phoneDevices() async throws -> PhoneDevices { try await server.phoneDevices() }
  }

  private func texts(_ view: NSView) -> [String] { lookViews(view).compactMap { ($0 as? NSTextField)?.stringValue } }

  private func wait(_ what: String, seconds: Double = 30, _ met: () async -> Bool) async throws {
    for _ in 0..<Int(seconds * 5) {
      if await met() { return }
      try await Task.sleep(for: .milliseconds(200))
    }
    Issue.record("Waited in vain: \(what)")
  }

  private func save(_ view: NSView, _ name: String) throws {
    guard let folder = ProcessInfo.processInfo.environment["FOX_PHONE_PICTURES"] else { return }
    view.layoutSubtreeIfNeeded()
    let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    rep.size = view.bounds.size
    view.cacheDisplay(in: view.bounds, to: rep)
    try #require(rep.representation(using: .png, properties: [:])).write(to: URL(filePath: folder).appending(path: name + ".png"))
  }

  @Test(.timeLimit(.minutes(3))) func aPhoneShowsEverywhere() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let environment = ProcessInfo.processInfo.environment
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-phone-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var running = [Process]()
    defer {
      for process in running where process.isRunning { process.terminate(); process.waitUntilExit() }
      try? FileManager.default.removeItem(at: folder)
    }
    func serve() async throws -> (Process, URL) {
      let process = Process(), output = Pipe()
      process.executableURL = URL(filePath: try #require(environment["FOX_SETUP_TEST_NODE"]))
      process.arguments = [try #require(environment["FOX_REAL_SERVER"]), "--host", "127.0.0.1", "--port", "47915"]
      process.currentDirectoryURL = folder
      process.environment = [
        "PATH": "/usr/bin:/bin", "HOME": folder.path, "TMPDIR": folder.path, "SHELL": "/bin/sh",
        "CODEX_HOME": folder.path, "FOXDB_HOME": folder.appending(path: "db").path,
        "T3CODE_HOME": folder.appending(path: "server").path, "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
      ]
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      try process.run()
      running.append(process)
      for try await line in output.fileHandleForReading.bytes.lines {
        guard let range = line.range(of: "pairingUrl: "), let link = URL(string: String(line[range.upperBound...])) else { continue }
        return (process, link)
      }
      throw FoxClientError.disconnected
    }
    let (first, link) = try await serve()
    let base = try #require(URL(string: "/", relativeTo: link)?.absoluteURL)
    let server = try RemoteServer(pairingLink: link, model: FoxModel(instanceId: "codex", model: "default"))
    let suite = "FoxPhoneLive." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let app = Application(server: server, destination: Destination(base: base, environmentID: "live", local: true), defaults: defaults)
    app.start(hidden: true)
    let following = Task { for await state in server.connection() { app.connection(state) } }
    defer { following.cancel(); app.main.close() }
    try await wait("the server") { app.workspace.connected }

    let progress = FirstRunProgress(defaults)
    progress.move(to: .phone)
    let page = FirstRunPage(app, progress: progress, preview: true)
    page.frame.size = NSSize(width: 1000, height: 720)
    try await Task.sleep(for: .seconds(2))
    #expect(page.phones.isEmpty)
    try save(page, "1-page-before")

    let host = Host(server)
    var routes = PhoneRoutes(local: { base })
    routes.paired = { app.workspace.rememberPhone($0) }
    let sheet = PhoneSheet(app.workspace.s, language: nil, host: host, routes: routes, permissions: app.workspace.permissions)
    sheet.render()
    let content = try #require(sheet.dialog.panel.contentView)
    await sheet.step(0)
    try save(content, "2-sheet-code")
    func pair() async throws -> Process {
      let phone = Process()
      phone.executableURL = URL(filePath: try #require(environment["FOX_REAL_PHONE"]))
      phone.arguments = [try #require(await host.link).absoluteString]
      phone.standardOutput = FileHandle.nullDevice
      phone.standardError = FileHandle.nullDevice
      try phone.run()
      running.append(phone)
      return phone
    }
    let phone = try await pair()
    var second = 1
    try await wait("the sheet") {
      await sheet.step(second)
      second += 2
      return texts(content).contains("Your phone is connected")
    }
    #expect(!texts(content).contains { $0.contains("Native") })
    try save(content, "3-sheet-connected")
    try await wait("the page") { texts(page).contains("Your phone is connected") }
    #expect(lookViews(page).contains { ($0 as? SoftButton)?.title == "Connect another" })
    try save(page, "4-page-connected")

    let again = PhoneSheet(app.workspace.s, language: nil, host: host, routes: routes, permissions: app.workspace.permissions)
    again.render()
    await again.step(0)
    let anew = try #require(again.dialog.panel.contentView)
    #expect(lookViews(anew).contains { $0.accessibilityLabel() == "Your phone is connected" })
    try save(anew, "5-sheet-again")
    again.stop()

    let settings = Settings(app.workspace)
    settings.frame = NSRect(x: 0, y: 0, width: 1080, height: 760)
    for section in [Settings.Page.general, .about] {
      settings.select(section)
      try await wait("settings \(section)") { texts(settings).contains("Your phone is connected") }
      #expect(!texts(settings).contains { $0.contains("Fox Native") }, "\(section)")
      try save(settings, "6-settings-\(section)")
    }

    // Fox restarts its server to open it for the network; the page is made anew.
    first.terminate()
    first.waitUntilExit()
    _ = try await serve()
    try await wait("the server after its restart", seconds: 60) { app.workspace.connected }
    let later = FirstRunPage(app, progress: progress, preview: true)
    later.frame.size = page.frame.size
    try await wait("the page after the restart", seconds: 60) { texts(later).contains("Your phone is connected") }

    phone.terminate()
    phone.waitUntilExit()
    try await wait("the phone that is off") { texts(later).contains("Your phone is paired") }
    try save(later, "7-page-phone-off")

    // The sheet closes just before it could see the phone.
    let quick = PhoneSheet(app.workspace.s, language: nil, host: host, routes: routes, permissions: app.workspace.permissions)
    quick.render()
    await quick.step(0)
    _ = try await pair()
    try await wait("a second phone") { (try? await server.phoneDevices().devices.count) == 2 }
    quick.stop()
    try await wait("both on the page") { later.phones.count == 2 && texts(later).contains("Your phone is connected") }
    try save(later, "8-page-two")
  }
}
#endif
