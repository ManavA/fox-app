import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Pictures of the connections page, the note, the button with its list, and the menu bar list. Shows no window.
@MainActor struct ConnectionsPictures {
  nonisolated private static let folder = ProcessInfo.processInfo.environment["FOX_CONNECTIONS_PICTURES"]

  private static let access = #"""
    {"type":"snapshot","payload":{"pairingLinks":[],"clientSessions":[
      {"sessionId":"own","client":{"label":"Studio Mac","os":"macOS"},"connected":true,"current":true},
      {"sessionId":"phone","client":{"label":"Field phone","deviceType":"mobile","os":"iOS","ipAddress":"192.168.1.20"},"scopes":["orchestration:read","orchestration:operate","terminal:operate"],"issuedAt":"2026-12-28T09:00:00Z","lastConnectedAt":"2026-12-30T10:00:00Z","connected":true,"route":"network","current":false},
      {"sessionId":"tablet","client":{"label":"Kitchen tablet","deviceType":"tablet","os":"iPadOS"},"scopes":["orchestration:read"],"issuedAt":"2026-12-20T09:00:00Z","lastConnectedAt":"2026-12-29T10:00:00Z","connected":false,"current":false},
      {"sessionId":"browser","client":{"label":"Safari","deviceType":"desktop","os":"macOS","browser":"Safari"},"scopes":["orchestration:operate"],"issuedAt":"2026-12-20T09:00:00Z","lastConnectedAt":"2026-12-29T10:00:00Z","connected":true,"route":"tailscale","current":false}]}}
    """#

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

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_ONELIST_ADD_PICTURES"] != nil))
  func captureAddComputer() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let folder = try #require(ProcessInfo.processInfo.environment["FOX_ONELIST_ADD_PICTURES"])
    let root = URL(filePath: folder, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for (mode, dark) in [("light", false), ("dark", true)] {
      for width in [400, 520] {
        var prefs = Preferences()
        prefs.mode = dark ? .dark : .light
        let form = PairingForm(Style(prefs), language: "en", width: CGFloat(width)) { _, _ in }
        let view = try #require(form.dialog.panel.contentView)
        func paint(_ state: String) throws {
          view.layoutSubtreeIfNeeded()
          let size = view.bounds.size
          let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil,
            pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2), bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 32))
          bitmap.size = size
          view.cacheDisplay(in: view.bounds, to: bitmap)
          try #require(bitmap.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "add-\(state)-\(mode)-\(width).png"))
        }
        form.render()
        try paint("looking")
        form.accept([
          NearbyComputer(id: "first", name: "Laptop", address: "laptop.local"),
          NearbyComputer(id: "second", name: "Laptop", address: "laptop.example"),
        ])
        try paint("found")
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        let field = try #require(all(view).compactMap { $0 as? NSTextField }
          .first { $0.accessibilityLabel() == "Name, address or code" })
        field.stringValue = "Laptop"
        field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
        try #require(all(view).compactMap { $0 as? ActionButton }.first { $0.title == "Next" }).performClick(nil)
        try paint("choose")
      }
    }
  }

  @Test(.enabled(if: folder != nil)) func capture() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let access = try JSONDecoder().decode(JSONValue.self, from: Data(Self.access.utf8))
    for theme in ["light", "dark", "terminal", "de"] {
      var preferences = Preferences()
      preferences.mode = theme == "light" ? .light : .dark
      if theme == "terminal" { preferences.appLook = .terminal }
      if theme == "de" { preferences.language = "de" }
      NativeStrings.choice = preferences.language
      defer { NativeStrings.choice = nil }

      let fixture = try SettingsPagesFixture(preferences, changes: ["subscribeAuthAccess": access])
      let settings = fixture.settings
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 860), styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = settings
      window.appearance = fixture.workspace.appearance
      await fixture.open(.computers)
      try save(settings, "page-\(theme)")
      for id in ["phone", "laptop"] { settings.hostState.open.insert(Settings.connectionFold(id)) }
      settings.redrawHostPage()
      try save(settings, "details-\(theme)")
      window.setContentSize(NSSize(width: 760, height: 860))
      settings.redrawHostPage()
      try save(settings, "small-\(theme)")
      window.setContentSize(NSSize(width: 1080, height: 860))
      await fixture.open(.access)
      try save(settings, "sharing-\(theme)")
      window.close()

      let suite = "FoxConnectionsPictures." + UUID().uuidString
      let defaults = try #require(UserDefaults(suiteName: suite))
      let server = FixtureServer(sample: true)
      var shells = server.shell().makeAsyncIterator()
      let app = Application(server: server, live: false,
        destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: true), defaults: defaults)
      defer { app.main.close(); defaults.removePersistentDomain(forName: suite) }
      let w = app.workspace
      w.update(try #require(try await shells.next()))
      w.connected = true
      w.tabs.sidebar = true
      w.apply(preferences)
      app.main.appearance = w.appearance
      app.connections.isInFront = { true }
      app.connections.accept(try JSONDecoder().decode(JSONValue.self, from: Data(#"{"type":"snapshot","payload":{"clientSessions":[]}}"#.utf8)))
      app.connections.accept(access)
      w.showDeviceNote(NativeStrings.format("%@ is connected", "Field phone"))
      w.frame.size = NSSize(width: 1230, height: 820)
      try save(w, "window-\(theme)")
      try save(WindowFrameMenu(w.connectionsMenu(), style: w.s, width: 280), "list-\(theme)")
      let alerts = AlertsList(w) { _ in }
      alerts.refresh()
      alerts.appearance = w.appearance
      try save(alerts, "alerts-\(theme)")
    }
  }
}
