import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Draws the first window, the phone sheet and the ways in into files. No window is shown.
@Suite(.serialized) @MainActor struct ProofPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PROOF_PICTURES"] != nil)) func pictures() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PROOF_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let language = NativeStrings.choice
    defer { NativeStrings.choice = language }
    func save(_ name: String, _ view: NSView, _ appearance: NSAppearance?) throws {
      let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearance = appearance
      if view.superview == nil { window.contentView = view }
      defer { window.close() }
      view.layoutSubtreeIfNeeded()
      let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: rep)
      try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
    }
    for (name, mode, look, words, size) in [
      ("light", Mode.light, AppLook.standard, nil, NSSize(width: 620, height: 510)), ("dark", .dark, .standard, nil, NSSize(width: 620, height: 510)),
      ("terminal", .dark, .terminal, nil, NSSize(width: 620, height: 510)), ("small-german", .light, .standard, "de", NSSize(width: 500, height: 430)),
    ] as [(String, Mode, AppLook, String?, NSSize)] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.appLook = look
      preferences.language = words
      NativeStrings.choice = words
      let style = Style(preferences)
      #if FOX_STORE
        for page in [StoreWelcome.Page.welcome, .connect] {
          let view = StoreWelcome(style)
          view.frame.size = NSSize(width: size.width, height: max(610, size.height))
          view.show(page)
          try save("store-\(name)-\(page)", view, style.appearance)
          if page == .connect {
            let host = try #require(URL(string: "https://host.example.com"))
            view.reset([Destination(base: host, environmentID: "host", local: false)])
            view.method.selectedSegment = 1
            view.change()
            view.note.stringValue = NativeStrings.waitingForComputer(at: host)
            try save("store-\(name)-retry", view, style.appearance)
          }
        }
      #else
        for state in ["start", "link", "stalled", "stopped"] {
          let view = Welcome(style)
          view.frame.size = size
          switch state {
          case "link": view.pairing = true
          case "stalled":
            view.stalled = true
            view.note.stringValue = NativeStrings.format("%@ can’t be reached. Check that it is on and that this Mac is on its network.", "192.168.1.20:3773")
          case "stopped":
            view.showLog = true
            view.labelLocal("Try again")
            view.note.stringValue = EngineError.missingBundle.words
          default: break
          }
          try save("first-\(name)-\(state)", view, style.appearance)
        }
        let suite = "FoxProofPictures." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = Application(server: ProjectSettingsTestHost(configuration: ["server.discoverSourceControl": .object([:])]), live: false,
          destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: true), defaults: defaults)
        defer { app.main.close() }
        app.workspace.apply(preferences)
        app.workspace.connected = true
        app.workspace.permissions = ["access:write"]
        app.sharedRoutes = (true, false)
        app.closePhoneRoute = { _ in }
        let settings = Settings(app.workspace)
        settings.frame.size = NSSize(width: size.width + 260, height: 900)
        settings.select(.computers)
        try await Task.sleep(for: .milliseconds(80))
        try save("ways-\(name)", settings, style.appearance)
        func setup(_ step: FirstRunProgress.Step) throws -> FirstRunPage {
          let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
          progress.move(to: step)
          let page = FirstRunPage(app, progress: progress, step: step, preview: true)
          page.frame.size = NSSize(width: max(size.width, 760), height: max(size.height, 600))
          return page
        }
        let control = try setup(.look)
        control.permissionHelper = StandInPermissionCard()
        control.macControl = .init(hasChannel: { true }, status: { throw FoxClientError.rejected("No answer.") },
          turn: { _ in false }, test: { nil })
        control.move(to: .permissions)
        try await Task.sleep(for: .milliseconds(200))
        try save("control-\(name)", control, style.appearance)
        control.macControl?.status = { .init(enabled: false, availability: "no-helper") }
        control.checkPermissions()
        try await Task.sleep(for: .milliseconds(200))
        try save("control-missing-helper-\(name)", control, style.appearance)
        let work = try setup(.work), off = #"{"instanceId":"codex","driver":"codex","displayName":"Codex","enabled":false,"installed":true,"auth":{"status":"authenticated"}}"#
        let agents = [try JSONDecoder().decode(SetupAgent.self, from: Data(off.utf8))]
        work.showAgentPreview(agents)
        work.showImportPreview([])
        try save("work-\(name)", work, style.appearance)
        let list = try setup(.agents)
        list.showAgentPreview(agents)
        try await Task.sleep(for: .milliseconds(200))
        try save("agents-\(name)", list, style.appearance)
      #endif
      let host = PhoneSheetHost(), network = try #require(URL(string: "http://192.168.1.20:4010"))
      let sheet = PhoneSheet(style, language: words, host: host, routes: PhoneRoutes(local: { network }),
        permissions: ["access:write", "orchestration:operate"], alerts: {}, devices: {})
      sheet.render()
      await sheet.step(0, now: PhoneSheetTests.start)
      await host.join(connected: false)
      await sheet.step(1, now: PhoneSheetTests.start + 1)
      try save("phone-waiting-\(name)", try #require(sheet.dialog.panel.contentView), style.appearance)
      await host.join()
      await sheet.step(3, now: PhoneSheetTests.start + 3)
      try save("phone-\(name)", try #require(sheet.dialog.panel.contentView), style.appearance)
      let fixture = try SettingsPagesFixture(preferences), window = SheetWindow(fixture.workspace)
      window.setContentSize(size)
      defer { window.close() }
      let chat = try #require(fixture.workspace.shell.chats.first)
      fixture.workspace.askToShare(chat, status: .unknown, check: { .unknown }, copy: { _ in }) {
        throw FoxClientError.disconnected
      }
      let dialog = try #require(window.attachedSheet)
      try save("guest-\(name)", try #require(dialog.contentView), style.appearance)
      window.endSheet(dialog)
    }
  }
}
