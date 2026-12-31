import AppKit
import Darwin
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct GeneralSettingsPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_GENERAL_PICTURES"] != nil))
  func captureGeneralSettings() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_GENERAL_PICTURES"]))
    let real = environment["FOX_GENERAL_REAL"] == "1"
    NSApplication.shared.setActivationPolicy(real ? .accessory : .prohibited)
    try #require(!NSApp.isActive)
    let size = NSSize(width: 1440, height: 900)
    let frame = NSRect(origin: .zero, size: size)
    let window = NSWindow(contentRect: frame,
      styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
    let application = Application(server: FixtureServer(), live: false, window: window)
    let workspace = application.workspace
    let decoder = JSONDecoder()
    workspace.providers = try decoder.decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","displayName":"Codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},{"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]"#.utf8))
    let shell = try decoder.decode(ShellState.self, from: Data(
      """
      {"projects":[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map"},
      {"id":"field-notes","name":"field-notes","path":"/sample/field-notes"}],
      "chats":[{"id":"distance","projectID":"trail-map","title":"Fix the distance function",
      "status":"idle","updatedAt":0,"unread":false,"model":{"instanceId":"codex","model":"gpt-5.4"}},
      {"id":"write","projectID":"field-notes","title":"Summarize the field notes",
      "status":"idle","updatedAt":-120,"unread":false,"model":{"instanceId":"claude","model":"claude-sonnet"}}],
      "groups":[],"stale":false}
      """.utf8))
    workspace.update(shell)
    workspace.connected = true
    let settings = Settings(workspace)
    settings.generalHost.loaded = true
    settings.generalHost.phones = try decoder.decode(GeneralPhoneStatus.self, from: Data(
      #"{"phones":[],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":null}}"#.utf8))
    settings.generalHost.config = try decoder.decode(GeneralHostConfiguration.self, from: Data(
      #"{"telemetry":{"effectiveTier":"off","configuredTier":"off","lockedBy":"environment"},"superAgent":{"on":false,"availability":"unavailable"}}"#.utf8))
    let scene = Surface(frame: frame), shadow = Surface(), border = Surface()
    window.contentView = scene
    window.setContentSize(size)
    defer { window.close() }
    for (mode, name): (Mode, String) in [(.light, "light"), (.dark, "dark")] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.look = .classic
      preferences.language = "en"
      preferences.sidebarAgentsByState = true
      workspace.apply(preferences)
      workspace.status.stringValue = ""
      let style = workspace.s
      window.appearance = style.appearance
      scene.put(workspace, 0, 0, 1440, 900)
      let chat = try #require(workspace.focused)
      chat.transcript.accept(.snapshot([
        ChatMessage(id: "question", role: .user, text: "Check the distance calculation on the trail map.", createdAt: .now),
        ChatMessage(id: "answer", role: .assistant, text: "I corrected the distance function and checked the north ridge loop. The route now measures 6.4 km.", createdAt: .now),
      ]))
      scene.put(shadow, 180, 96, 1080, 760)
      shadow.paint(style.canvas, 12)
      shadow.layer?.shadowColor = NSColor.black.cgColor
      shadow.layer?.shadowOpacity = style.dark ? 0.5 : 0.22
      shadow.layer?.shadowRadius = 14
      shadow.layer?.shadowOffset = CGSize(width: 0, height: -10)
      shadow.put(border, 0, 0, 1080, 760)
      border.paint(style.canvas, 12, style.line.withAlphaComponent(0.65))
      border.layer?.masksToBounds = true
      border.put(settings, 1, 1, 1078, 758)
      settings.select(.general)
      scene.layoutSubtreeIfNeeded()
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      let end = max(0, (rows.documentView?.frame.height ?? 0) - rows.contentSize.height)
      let directory = folder.appending(path: name)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let middle = min(end, max(0, (rows.scrollOffset(for: "Combine the same project from all computers") ?? 637) - 32))
      for (index, offset) in [0, middle, end].enumerated() {
        rows.contentView.scroll(to: NSPoint(x: 0, y: offset))
        rows.reflectScrolledClipView(rows.contentView)
        let bitmap: NSBitmapImageRep
        if real {
          window.orderBack(nil)
          window.displayIfNeeded()
          try await Task.sleep(for: .milliseconds(200))
          if let image = captureWindow(window), image.width == 2880, image.height == 1800 {
            bitmap = NSBitmapImageRep(cgImage: image)
          } else {
            print("General Settings real-window capture unavailable. Using AppKit bitmap.")
            bitmap = try makeBitmap(scene, frame)
          }
          window.orderOut(nil)
        } else {
          bitmap = try makeBitmap(scene, frame)
        }
        #expect(!window.isKeyWindow && !NSApp.isActive)
        let filename = index == 0 ? "settings-general" : "settings-general-\(index + 1)"
        try #require(bitmap.representation(using: .png, properties: [:]))
          .write(to: directory.appending(path: filename + ".png"))
      }
      try captureAdditionalStates(settings, scene: scene, frame: frame, directory: directory)

    }
  }

  private func captureAdditionalStates(
    _ settings: Settings, scene: Surface, frame: NSRect, directory: URL
  ) throws {
    let workspace = settings.workspace
    let style = workspace.s
    workspace.permissions = ["access:write", "settings:write", "orchestration:operate"]
    settings.generalHost.phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(
      #"{"phones":[{"id":"field-notes","label":"Phone","confirmedAt":"2026-12-30T00:00:00Z","current":false}],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":{"start":"22:00","end":"07:00","timeZone":"America/Los_Angeles"}}}"#.utf8))
    settings.change { $0.confirmThreadArchive = true }
    scene.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    if let phone = rows.scrollOffset(for: "Phone") {
      rows.contentView.scroll(to: NSPoint(x: 0, y: max(0, phone - 38)))
      rows.reflectScrolledClipView(rows.contentView)
    }
    try write(scene, frame: frame, directory: directory, name: "phone-quiet-hours")
    let restore = try #require(settings.restoreDefaultsConfirmation())
    try writeDialog(restore, over: scene, frame: frame, directory: directory, name: "restore-device-defaults")

    let low = try JSONDecoder().decode(GeneralHostConfiguration.Telemetry.self, from:
      Data(#"{"effectiveTier":"off","configuredTier":"off"}"#.utf8))
    let high = try JSONDecoder().decode(GeneralHostConfiguration.Telemetry.self, from:
      Data(#"{"effectiveTier":"full","configuredTier":"full"}"#.utf8))
    let raise = GeneralTelemetryHost(id: "field-notes", name: "field-notes", status: low, writable: true)
    let lower = GeneralTelemetryHost(id: "trail-map", name: "trail-map", status: high, writable: true)
    let telemetry = settings.telemetryReview(.minimal, current: .off, hosts: [lower, raise], raises: [raise])
    try writeDialog(telemetry, over: scene, frame: frame, directory: directory, name: "telemetry-review")

    let address = try JSONDecoder().decode(PhoneAlertsSetup.self, from:
      Data(#"{"state":"ready","url":"https://trail-map.example"}"#.utf8))
    let setup = GeneralPhoneDialog(settings: settings, server: try GeneralHostFixture(), address: address)
    setup.render()
    try writeDialog(setup.dialog, over: scene, frame: frame, directory: directory, name: "phone-setup")

    let code = try #require(URL(string: "https://trail-map.example/#token=field-notes"))
    let pairedSetup = GeneralPhoneDialog(settings: settings, server: try GeneralHostFixture(), address: address,
      link: (id: "field-notes", url: code))
    pairedSetup.render()
    try writeDialog(pairedSetup.dialog, over: scene, frame: frame, directory: directory, name: "phone-setup-code")

    settings.generalHost.phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(
      #"{"phones":[],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":null}}"#.utf8))
    settings.change { $0.confirmThreadArchive = nil }
    workspace.permissions = []
    settings.appearance = style.appearance
  }

  private func writeDialog(
    _ dialog: GeneralDialog, over scene: Surface, frame: NSRect, directory: URL, name: String
  ) throws {
    let body = try #require(dialog.panel.contentView)
    let size = body.frame.size
    dialog.panel.contentView = nil
    let veil = Surface()
    veil.paint(NSColor.black.withAlphaComponent(0.24))
    scene.put(veil, 0, 0, frame.width, frame.height)
    scene.put(body, (frame.width - size.width) / 2, (frame.height - size.height) / 2, size.width, size.height)
    defer {
      veil.removeFromSuperview()
      body.removeFromSuperview()
    }
    try write(scene, frame: frame, directory: directory, name: name)
  }

  private func write(_ scene: Surface, frame: NSRect, directory: URL, name: String) throws {
    scene.layoutSubtreeIfNeeded()
    let bitmap = try makeBitmap(scene, frame)
    try #require(bitmap.representation(using: .png, properties: [:]))
      .write(to: directory.appending(path: name + ".png"))
  }

  private func makeBitmap(_ scene: NSView, _ frame: NSRect) throws -> NSBitmapImageRep {
    let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2880,
      pixelsHigh: 1800, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    bitmap.size = frame.size
    scene.cacheDisplay(in: frame, to: bitmap)
    return bitmap
  }

  private func captureWindow(_ window: NSWindow) -> CGImage? {
    typealias Capture = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return nil }
    return unsafeBitCast(symbol, to: Capture.self)(.null,
      CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
      CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
  }
}
