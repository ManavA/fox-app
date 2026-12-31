import AppKit
import Darwin
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct AppearanceSettingsPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_APPEARANCE_PICTURES"] != nil))
  func captureAppearanceSettings() async throws {
    let environment = ProcessInfo.processInfo.environment
    let folder = URL(filePath: try #require(environment["FOX_APPEARANCE_PICTURES"]))
    let real = environment["FOX_APPEARANCE_REAL"] == "1"
    if real {
      let check = Process()
      check.executableURL = URL(filePath: "/usr/sbin/ioreg")
      check.arguments = ["-c", "IOHIDSystem"]
      let output = Pipe()
      check.standardOutput = output
      try check.run()
      let data = output.fileHandleForReading.readDataToEndOfFile()
      check.waitUntilExit()
      let idle = String(decoding: data, as: UTF8.self).split(separator: "\n")
        .first { $0.contains("\"HIDIdleTime\"") }?.split(separator: " ").last.flatMap { UInt64($0) }
      try #require((idle ?? 0) >= 60_000_000_000, "Real-window capture requires an idle Mac.")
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
    workspace.permissions = ["settings:write"]
    settings.appearanceTerminalHosts = ["current": .defaults]
    settings.appearanceTerminalLoaded = true
    let scene = Surface(frame: frame), shadow = AppearanceCaptureShadow(), border = Surface()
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
        ChatMessage(id: "answer", role: .assistant, text: """
          # Distance fix

          I checked the route in trail-map and corrected the distance calculation.

          | Route | Expected | Result |
          | --- | ---: | ---: |
          | North ridge | 5 | 5 |
          | Field loop | 5 | 5 |

          ```typescript
          export function distance(dx: number, dy: number) {
            return Math.hypot(dx, dy);
          }
          ```

          ```sh
          vpr test run src/distance.test.ts
          ```

          **Proof** · 2 checks passed
          """, createdAt: .now),
      ]))
      scene.put(shadow, 154, 70, 1132, 822)
      shadow.dark = style.dark
      shadow.needsDisplay = true
      shadow.put(border, 26, 26, 1080, 760)
      border.paint(style.canvas, 12, style.line.withAlphaComponent(0.65))
      border.layer?.masksToBounds = true
      border.put(settings, 1, 1, 1078, 758)
      settings.appearanceGalleryOpen = true
      settings.select(.appearance)
      scene.layoutSubtreeIfNeeded()
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      let end = max(0, (rows.documentView?.frame.height ?? 0) - rows.contentSize.height)
      #if FOX_STORE
        let edition = "store"
      #else
        let edition = "direct"
      #endif
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let targetOffsets: [(String, CGFloat)] = [
        ("Contrast", 263), ("Chat rows in the side list", -5),
        ("Code colors", 287), ("Readable terminal colors", 26),
      ]
      let gallery = try #require(settings.themeGallery())
      let themeStart = try #require(rows.scrollOffset(for: "Themes"))
      let groupOffset = try #require(gallery.groupOffset("T3 Code"))
      let offsets = [0, max(0, themeStart + groupOffset + 19)] + targetOffsets.map { title, top in
        min(end, max(0, (rows.scrollOffset(for: title) ?? 0) - top))
      } + [end]
      for (index, offset) in offsets.enumerated() {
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
            print("Appearance Settings real-window capture unavailable. Using AppKit bitmap.")
            bitmap = try makeBitmap(scene, frame)
          }
          window.orderOut(nil)
        } else {
          bitmap = try makeBitmap(scene, frame)
        }
        #expect(!window.isKeyWindow && !NSApp.isActive)
        let suffix = index == 0 ? "" : "-\(index + 1)"
        let filename = "\(edition)-\(name)-settings-appearance" + suffix + ".png"
        try #require(bitmap.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: filename))
      }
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


@MainActor
private final class AppearanceCaptureShadow: Surface {
  var dark = false

  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowOffset = NSSize(width: 0, height: 10)
    shadow.shadowBlurRadius = 20
    shadow.shadowColor = NSColor.black.withAlphaComponent(dark ? 0.55 : 0.19)
    shadow.set()
    NSColor.black.setFill()
    NSBezierPath(roundedRect: NSRect(x: 26, y: 26, width: 1080, height: 760),
      xRadius: 12, yRadius: 12).fill()
    NSGraphicsContext.restoreGraphicsState()
  }
}
