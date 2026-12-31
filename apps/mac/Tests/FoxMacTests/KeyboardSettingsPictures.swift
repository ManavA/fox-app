import AppKit
import Darwin
@testable import FoxKit
import Testing

@testable import FoxMac

private final class KeyboardSettingsPictureShadow: NSView {
  var surfaceColor = NSColor.white
  var dark = false
  override var isFlipped: Bool { true }

  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(dark ? 0.5 : 0.22)
    shadow.shadowBlurRadius = 17
    shadow.shadowOffset = NSSize(width: 0, height: 12)
    shadow.set()
    surfaceColor.setFill()
    NSBezierPath(roundedRect: NSRect(x: 180, y: 96, width: 1080, height: 760),
      xRadius: 12, yRadius: 12).fill()
  }
}

@MainActor
struct KeyboardSettingsPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_KEYBOARD_PICTURES"] != nil))
  func captureKeyboardSettings() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_KEYBOARD_PICTURES"]))
    let real = environment["FOX_KEYBOARD_REAL"] == "1"
    #if FOX_STORE
      let edition = "store"
    #else
      let edition = "direct"
    #endif
    if real {
      let output = Pipe()
      let idle = Process()
      idle.executableURL = URL(filePath: "/usr/sbin/ioreg")
      idle.arguments = ["-c", "IOHIDSystem"]
      idle.standardOutput = output
      try idle.run()
      let values = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
      idle.waitUntilExit()
      let duration = values.split(separator: "\n").first { $0.contains("HIDIdleTime") }?.split(separator: " ").last.flatMap { UInt64($0) }
      try #require((duration ?? 0) >= 60_000_000_000, "Real-window capture requires an idle Mac.")
    }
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
    let host = try KeyboardHostFake()
    settings.keyboardHostFixtures = [
      .init(id: "trail-map", name: "trail-map", server: host,
        permissions: ["settings:write", "orchestration:operate"]),
      .init(id: "field-notes", name: "field-notes", server: host,
        permissions: ["settings:write", "orchestration:operate"]),
    ]
    workspace.sharedKeybindings = try await host.settingsKeybindings()
    let scene = Surface(frame: frame), border = Surface()
    let shadow = KeyboardSettingsPictureShadow()
    window.contentView = scene
    window.setContentSize(size)
    defer { window.close() }
    for (mode, name): (Mode, String) in [(.light, "light"), (.dark, "dark")] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.look = .classic
      preferences.language = "en"
      preferences.sidebarAgentsByState = true
      preferences.sidebarRowLayout = ["top": ["agents", "title"], "middle": [], "bottom": []]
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
      shadow.surfaceColor = style.canvas
      shadow.dark = style.dark
      shadow.needsDisplay = true
      scene.put(shadow, 0, 0, 1440, 900)
      scene.put(border, 180, 96, 1080, 760)
      border.paint(style.canvas, 12, style.line.withAlphaComponent(0.65))
      border.layer?.masksToBounds = true
      border.put(settings, 1, 1, 1078, 758)
      settings.advancedExpanded = false
      settings.select(.keyboard)
      await settings.hostTask?.value
      scene.layoutSubtreeIfNeeded()
      let scroll = try #require(settings.shortcutsScroll)
      let doc = try #require(scroll.documentView)
      let anchors: [(String, Int, CGFloat)] = [
        ("navigation.back", 0, 7), ("chat.checkAndSearch", 0, 54),
        ("chat.newWithoutProject", 0, 8), ("thread.jump.5", 0, 0),
        ("thread.popout", 0, 42), ("thread.settle", 0, 0),
        ("composer.decreaseEffort", 0, 27), ("composer.sendAndNewThread", 0, 6),
        ("modelPicker.jump.3", 0, -6), ("modelPicker.toggle", 0, 35),
        ("terminal.focusRight", 0, -9), ("terminal.previous", 1, 20),
        ("terminal.toggle", 0, 46),
      ] + (mode == .light ? [
        ("preview.resetZoom", 0, 12), ("themeEditor.toggle", 0, 0),
        ("usage.period.day", 0, 38), ("workspace.closeTab", 0, 22),
      ] : [
        ("preview.find", 0, 23), ("appearance.cycle", 0, 83),
        ("usage.open", 0, -5), ("usage.period.quarter", 1, 41),
      ])
      let end = max(0, doc.frame.height - scroll.contentSize.height)
      let rows = descendants(doc).filter { $0.identifier != nil }
      let anchoredOffsets = try anchors.map { command, occurrence, margin -> CGFloat in
        let matches = rows.filter { $0.identifier?.rawValue == command }
        let view = try #require(matches.dropFirst(occurrence).first, "Capture row \(command)")
        return doc.convert(view.bounds, from: view).minY - margin
      }
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let navigation = try #require(settings.subviews.compactMap { $0 as? NSScrollView }.first)
      if real { window.orderBack(nil) }
      for (index, offset) in ([0] + anchoredOffsets + [end]).enumerated() {
        settings.advancedExpanded = index >= 14
        settings.renderSelection()
        if index >= 14 {
          navigation.contentView.scroll(to: NSPoint(x: 0,
            y: max(0, settings.selection.bounds.height - navigation.contentSize.height)))
          navigation.reflectScrolledClipView(navigation.contentView)
        }
        scroll.contentView.scroll(to: NSPoint(x: 0, y: min(end, max(0, offset))))
        scroll.reflectScrolledClipView(scroll.contentView)
        window.displayIfNeeded()
        let bitmap: NSBitmapImageRep
        if real, let image = captureWindow(window), image.width == 2880, image.height == 1800 {
          bitmap = NSBitmapImageRep(cgImage: image)
        } else {
          if real && index == 0 { print("Keyboard settings real-window capture unavailable. Using AppKit bitmap.") }
          bitmap = try makeBitmap(scene, frame)
        }
        #expect(!window.isKeyWindow && !NSApp.isActive)
        let position = index == 0 ? "settings-keybindings" : "settings-keybindings-\(index + 1)"
        try #require(bitmap.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: "\(edition)-\(name)-\(position).png"))
      }
      if real { window.orderOut(nil) }
    }
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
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
