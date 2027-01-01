import AppKit
import CryptoKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Pictures of the addresses of a computer and of the relay. Shows no window.
@MainActor struct RoutesPictures {
  nonisolated private static let folder = ProcessInfo.processInfo.environment["FOX_ROUTES_PICTURES"]
  private actor Grants: WorkspaceKeyStore {
    func load(base: URL, environmentID: String) -> Data? { nil }
    func save(_ value: Data?, base: URL, environmentID: String) {}
    func workspaceKey(_ destination: Destination) -> SymmetricKey { SymmetricKey(size: .bits256) }
  }

  private func save(_ view: NSView, _ name: String) throws {
    let root = URL(filePath: try #require(Self.folder), directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    view.layoutSubtreeIfNeeded()
    let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    bitmap.size = view.bounds.size
    view.cacheDisplay(in: view.bounds, to: bitmap)
    try #require(bitmap.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
  }

  @Test(.enabled(if: folder != nil)) func capture() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let lan = try #require(URL(string: "http://192.168.1.20:3773")), away = try #require(URL(string: "https://laptop.sample.ts.net"))
    let other = try #require(URL(string: "https://fox.example.com"))
    for theme in ["light", "dark", "terminal", "de"] {
      var preferences = Preferences()
      preferences.mode = theme == "light" || theme == "de" ? .light : .dark
      if theme == "terminal" { preferences.appLook = .terminal }
      if theme == "de" { preferences.language = "de" }
      NativeStrings.choice = preferences.language
      defer { NativeStrings.choice = nil }

      let suite = "FoxRoutesPictures." + UUID().uuidString
      let defaults = try #require(UserDefaults(suiteName: suite))
      let app = Application(server: FixtureServer(sample: true), live: false,
        destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: true), defaults: defaults)
      defer { app.main.close(); defaults.removePersistentDomain(forName: suite) }
      app.pairedSessionStore = Grants()
      app.changeRecord("home") { $0.customName = "Sample desktop" }
      app.workspace.connected = true
      app.workspace.apply(preferences)
      let laptop = Computer(Destination(base: lan, environmentID: "laptop", local: false), name: "Field laptop")
      laptop.facts.connected = true
      app.computers.append(laptop)
      app.pairedEnvironments.append(laptop.destination)
      app.changeRecord("laptop") { $0.name = "Field laptop"; $0.routes = [lan, away, other] }
      app.routeStates["laptop"] = RouteState(active: away, refused: [other])
      let routes = Settings(app.workspace)
      try await shoot(routes, app.workspace, "routes-" + theme, "laptop", sheet: "Add route Field laptop")

      let relay = #"{"on":true,"address":"https://relay.example","hasWord":false,"state":"word_needed","until":null}"#
      let pairing = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"step":{"step":"idle"},"computers":[{"environmentId":"far","label":"Cabin","os":"linux","status":"off","access":"memory","theirAccess":"memory"}],"relay":\#(relay)}"#.utf8))
      let fixture = try SettingsPagesFixture(preferences, changes: ["pairing.subscribe": pairing])
      await fixture.open(.computers)
      try await shoot(fixture.settings, fixture.workspace, "relay-" + theme, "current", sheet: nil)
    }
  }

  private func shoot(_ settings: Settings, _ workspace: Workspace, _ name: String, _ id: String, sheet label: String?) async throws {
    for (size, suffix) in [(NSSize(width: 1080, height: 860), ""), (NSSize(width: 760, height: 620), "-small")] {
      settings.frame.size = size
      let window = SheetWindow(settings)
      window.appearance = workspace.appearance
      if settings.page != .computers { settings.select(.computers) }
      settings.showConnection(id)
      settings.hostState.open.insert(Settings.Page.computers.rawValue + "|relay")
      try await Task.sleep(for: .milliseconds(120))
      settings.redrawHostPage()
      try save(settings, name + suffix)
      guard let label, suffix.isEmpty else { continue }
      let views = lookViews(settings).compactMap { $0 as? NSButton }
      let verb = NativeStrings.text("Add route")
      let button = try #require(views.first { $0.title == verb }, Comment(rawValue: label))
      button.performClick(nil)
      let form = try #require(window.attachedSheet)
      form.appearance = workspace.appearance
      try save(try #require(form.contentView), name + "-form")
    }
  }
}
