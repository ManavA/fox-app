import AppKit
import Darwin
@testable import FoxKit
import Testing

@testable import FoxMac

private final class ChatSettingsPictureShadow: NSView {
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
struct ChatSettingsPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_CHAT_PICTURES"] != nil))
  func captureChatSettings() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_CHAT_PICTURES"]))
    let real = environment["FOX_CHAT_REAL"] == "1"
    let direct = environment["FOX_CHAT_EDITION"] ?? "direct"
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
    let scene = Surface(frame: frame), border = Surface()
    let shadow = ChatSettingsPictureShadow()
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
      settings.select(.chat)
      scene.layoutSubtreeIfNeeded()
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      let end = max(0, (rows.documentView?.frame.height ?? 0) - rows.contentSize.height)
      let directory = folder
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let second = try #require(rows.scrollOffset(for: "Open file links in")) - 101
      let third = try #require(rows.scrollOffset(for: "Show changes")) - 182
      for (index, offset) in [0, second, third, end].enumerated() {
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
            print("Chat Settings real-window capture unavailable. Using AppKit bitmap.")
            bitmap = try makeBitmap(scene, frame)
          }
          window.orderOut(nil)
        } else {
          bitmap = try makeBitmap(scene, frame)
        }
        #expect(!window.isKeyWindow && !NSApp.isActive)
        let position = index == 0 ? "settings-chat" : "settings-chat-\(index + 1)"
        let filename = direct + "-" + name + "-" + position
        try #require(bitmap.representation(using: .png, properties: [:]))
          .write(to: directory.appending(path: filename + ".png"))
      }
      settings.composerAdvancedExpanded = true
      settings.change { $0.sendShortcut = .multiline }
      let advanced = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      advanced.contentView.scroll(to: .zero)
      advanced.reflectScrolledClipView(advanced.contentView)
      scene.layoutSubtreeIfNeeded()
      let bitmap = try makeBitmap(scene, frame)
      try #require(bitmap.representation(using: .png, properties: [:]))
        .write(to: directory.appending(path: direct + "-" + name + "-settings-chat-advanced.png"))
      settings.composerAdvancedExpanded = false
    }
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
